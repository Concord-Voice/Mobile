package com.concordvoice.crypto

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Minimal pure-Kotlin JSON parser so Android JVM unit tests never hit org.json stubs. */
private object AuthorityJson {
  fun parse(input: String): Any? {
    val p = Parser(input)
    val value = p.readValue()
    p.skipWs()
    if (!p.eof()) throw IllegalArgumentException("Trailing JSON")
    return value
  }

  fun quote(s: String): String = buildString(s.length + 2) {
    append('"')
    for (ch in s) {
      when (ch) {
        '"' -> append("\\\"")
        '\\' -> append("\\\\")
        '\b' -> append("\\b")
        '\u000C' -> append("\\f")
        '\n' -> append("\\n")
        '\r' -> append("\\r")
        '\t' -> append("\\t")
        else -> append(ch)
      }
    }
    append('"')
  }

  private class Parser(private val s: String) {
    var i = 0

    fun eof(): Boolean = i >= s.length

    fun skipWs() {
      while (i < s.length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++
    }

    fun readValue(): Any? {
      skipWs()
      if (eof()) throw IllegalArgumentException("Unexpected EOF")
      return when (s[i]) {
        '{' -> readObject()
        '[' -> readArray()
        '"' -> readString()
        't' -> consume("true", true)
        'f' -> consume("false", false)
        'n' -> consume("null", null)
        '-', in '0'..'9' -> readNumber()
        else -> throw IllegalArgumentException("Unexpected char at $i")
      }
    }

    private fun consume(lit: String, value: Any?): Any? {
      if (!s.startsWith(lit, i)) throw IllegalArgumentException("Invalid literal")
      i += lit.length
      return value
    }

    private fun readString(): String {
      i++ // opening "
      val out = StringBuilder()
      while (i < s.length) {
        val ch = s[i++]
        when (ch) {
          '"' -> return out.toString()
          '\\' -> {
            if (i >= s.length) throw IllegalArgumentException("Truncated escape")
            when (val esc = s[i++]) {
              '"', '\\', '/' -> out.append(esc)
              'b' -> out.append('\b')
              'f' -> out.append('\u000C')
              'n' -> out.append('\n')
              'r' -> out.append('\r')
              't' -> out.append('\t')
              'u' -> {
                if (i + 4 > s.length) throw IllegalArgumentException("Truncated unicode")
                out.append(s.substring(i, i + 4).toInt(16).toChar())
                i += 4
              }
              else -> throw IllegalArgumentException("Invalid escape")
            }
          }
          else -> out.append(ch)
        }
      }
      throw IllegalArgumentException("Unterminated string")
    }

    private fun readNumber(): Long {
      val start = i
      if (s[i] == '-') i++
      while (i < s.length && s[i] in '0'..'9') i++
      if (i < s.length && (s[i] == '.' || s[i] == 'e' || s[i] == 'E')) {
        throw IllegalArgumentException("Non-integer number")
      }
      return s.substring(start, i).toLong()
    }

    private fun readArray(): List<Any?> {
      i++ // [
      val list = ArrayList<Any?>()
      skipWs()
      if (i < s.length && s[i] == ']') {
        i++
        return list
      }
      while (true) {
        list.add(readValue())
        skipWs()
        if (i >= s.length) throw IllegalArgumentException("Unterminated array")
        when (s[i++]) {
          ',' -> continue
          ']' -> return list
          else -> throw IllegalArgumentException("Expected , or ]")
        }
      }
    }

    private fun readObject(): Map<String, Any?> {
      i++ // {
      val map = LinkedHashMap<String, Any?>()
      skipWs()
      if (i < s.length && s[i] == '}') {
        i++
        return map
      }
      while (true) {
        skipWs()
        if (i >= s.length || s[i] != '"') throw IllegalArgumentException("Expected key")
        val key = readString()
        skipWs()
        if (i >= s.length || s[i++] != ':') throw IllegalArgumentException("Expected :")
        map[key] = readValue()
        skipWs()
        if (i >= s.length) throw IllegalArgumentException("Unterminated object")
        when (s[i++]) {
          ',' -> continue
          '}' -> return map
          else -> throw IllegalArgumentException("Expected , or }")
        }
      }
    }
  }
}

data class StoredAuthorityHead(
  val chainHeadBase64: String,
  val deviceHeadBase64: String?,
  val everEnrolled: Boolean,
  val pinBase64: String,
  val acceptedPinBase64: String,
)

data class RealmHighWater(
  val gen: Long,
  val serial: Long,
  val minValid: Long,
)

/** Abstract encrypted blob backing so JVM JUnit tests run with real JCA AES-256-GCM without Keystore. */
interface AuthorityVaultBacking {
  fun read(key: String): ByteArray?

  fun write(key: String, bytes: ByteArray)

  fun clearAll()

  fun seal(plaintext: ByteArray, aad: ByteArray): ByteArray

  fun open(ciphertext: ByteArray, aad: ByteArray): ByteArray
}

class AndroidAuthorityVaultBacking(
  private val dir: File,
  private val strongBox: Boolean,
) : AuthorityVaultBacking {
  private val alias = "com.concordvoice.authority.heads"

  private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun file(key: String): File = File(dir, "$key.bin")

  private fun key(createIfMissing: Boolean): SecretKey {
    val ks = keyStore()
    (ks.getKey(alias, null) as? SecretKey)?.let { return it }
    if (!createIfMissing) fail(Failure.HEADTAMPERED)
    val make: (Boolean) -> SecretKey = { box ->
      KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        val builder =
          KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
        if (box && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          builder.setIsStrongBoxBacked(true)
        }
        init(builder.build())
        generateKey()
      }
    }
    return try {
      if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) make(true) else make(false)
    } catch (e: Exception) {
      if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && e is StrongBoxUnavailableException) {
        make(false)
      } else {
        throw e
      }
    }
  }

  override fun read(key: String): ByteArray? {
    val f = file(key)
    return try {
      AtomicFile(f).readFully()
    } catch (_: java.io.FileNotFoundException) {
      null
    } catch (_: Exception) {
      fail(Failure.HEADTAMPERED)
    }
  }

  override fun write(key: String, bytes: ByteArray) {
    if (!dir.exists()) dir.mkdirs()
    val af = AtomicFile(file(key))
    val out = af.startWrite()
    try {
      out.write(bytes)
      af.finishWrite(out)
    } catch (e: Exception) {
      af.failWrite(out)
      throw e
    }
  }

  override fun clearAll() {
    dir.listFiles()?.forEach { it.delete() }
    runCatching { keyStore().deleteEntry(alias) }
  }

  override fun seal(plaintext: ByteArray, aad: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key(createIfMissing = true))
    cipher.updateAAD(aad)
    return byteArrayOf(0x01) + cipher.iv + cipher.doFinal(plaintext)
  }

  override fun open(ciphertext: ByteArray, aad: ByteArray): ByteArray {
    if (ciphertext.size < 1 + 12 + 16 || ciphertext[0] != 0x01.toByte()) {
      fail(Failure.HEADTAMPERED)
    }
    val secret = key(createIfMissing = false)
    return try {
      val iv = ciphertext.copyOfRange(1, 13)
      val body = ciphertext.copyOfRange(13, ciphertext.size)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, iv))
      cipher.updateAAD(aad)
      cipher.doFinal(body)
    } catch (_: AEADBadTagException) {
      fail(Failure.HEADTAMPERED)
    } catch (e: ConcordCryptoException) {
      throw e
    } catch (_: Exception) {
      fail(Failure.HEADTAMPERED)
    }
  }
}

/**
 * Monotonic integrity-protected Account-Key Authority head & high-water store for Android.
 * Tampering ALWAYS throws HEADTAMPERED and NEVER deletes or resets persisted state.
 */
class ConcordAuthorityStore(private val backing: AuthorityVaultBacking) {
  private data class ParsedChainMeta(val seq: Long, val entryB64: String)

  private data class ParsedDeviceMeta(val seq: Long, val entryB64: String)

  private fun sha256Hex(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }

  private fun headKey(realmId: String, accountId: String): String = "head-${sha256Hex("$realmId:$accountId")}"

  private fun hwKey(realmId: String): String = "hw-${sha256Hex(realmId)}"

  private fun headAad(realmId: String, accountId: String): ByteArray =
    "concord-authority-head-v1\u0000$realmId\u0000$accountId".toByteArray(Charsets.UTF_8)

  private fun hwAad(realmId: String): ByteArray =
    "concord-authority-hw-v1\u0000$realmId".toByteArray(Charsets.UTF_8)

  private fun exactLong(arr: List<Any?>, index: Int): Long? = arr.getOrNull(index) as? Long

  private fun parseChainMeta(chainBytes: ByteArray, realmId: String, accountId: String): ParsedChainMeta {
    val arr =
      (runCatching { AuthorityJson.parse(String(chainBytes, Charsets.UTF_8)) }.getOrNull() as? List<Any?>)
        ?: fail(Failure.INVALIDINPUT)
    if (arr.size != 16 ||
      arr[0] != "concord-account-authority" ||
      exactLong(arr, 1) != 1L ||
      arr[2] != "chain-head" ||
      arr[3] != realmId ||
      arr[4] != accountId
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val headResultB64 = arr[5] as? String ?: fail(Failure.INVALIDINPUT)
    val seqIndex = arr[12] as? List<Any?> ?: fail(Failure.INVALIDINPUT)
    val seqIndexLen = seqIndex.size.toLong()
    if (headResultB64.isEmpty()) {
      if (seqIndexLen != 0L) fail(Failure.INVALIDINPUT)
      return ParsedChainMeta(0L, "")
    }
    val headResultBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(headResultB64)
    val resArr =
      (runCatching { AuthorityJson.parse(String(headResultBytes, Charsets.UTF_8)) }.getOrNull() as? List<Any?>)
        ?: fail(Failure.INVALIDINPUT)
    val resSeq = exactLong(resArr, 9) ?: fail(Failure.INVALIDINPUT)
    if (resArr.size != 27 ||
      resArr[0] != "concord-account-authority" ||
      exactLong(resArr, 1) != 1L ||
      resArr[2] != "result" ||
      resArr[3] != realmId ||
      resArr[4] != accountId ||
      resSeq < 1L ||
      resSeq != seqIndexLen
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val entryB64 = Base64.getEncoder().encodeToString(ConcordAuthorityCrypto.sha384(headResultBytes))
    return ParsedChainMeta(seqIndexLen, entryB64)
  }

  private fun parseDeviceMeta(
    deviceBytes: ByteArray, chainBytes: ByteArray, realmId: String, accountId: String,
  ): ParsedDeviceMeta {
    val expectedChainDigest = Base64.getEncoder().encodeToString(ConcordAuthorityCrypto.sha384(chainBytes))
    val arr =
      (runCatching { AuthorityJson.parse(String(deviceBytes, Charsets.UTF_8)) }.getOrNull() as? List<Any?>)
        ?: fail(Failure.INVALIDINPUT)
    if (arr.size != 11 ||
      arr[0] != "concord-account-authority" ||
      exactLong(arr, 1) != 1L ||
      arr[2] != "device-head" ||
      arr[3] != realmId ||
      arr[4] != accountId ||
      arr[8] != expectedChainDigest
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val lastResB64 = arr[6] as? String ?: fail(Failure.INVALIDINPUT)
    if (lastResB64.isEmpty()) return ParsedDeviceMeta(0L, "")
    val lastResBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(lastResB64)
    val drArr =
      (runCatching { AuthorityJson.parse(String(lastResBytes, Charsets.UTF_8)) }.getOrNull() as? List<Any?>)
        ?: fail(Failure.INVALIDINPUT)
    val dseq = exactLong(drArr, 9) ?: fail(Failure.INVALIDINPUT)
    if (drArr.size != 17 ||
      drArr[0] != "concord-account-authority" ||
      exactLong(drArr, 1) != 1L ||
      drArr[2] != "device-result" ||
      drArr[3] != realmId ||
      drArr[4] != accountId ||
      dseq < 1L
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val entryB64 = Base64.getEncoder().encodeToString(ConcordAuthorityCrypto.sha384(lastResBytes))
    return ParsedDeviceMeta(dseq, entryB64)
  }

  private data class LoadedEnvelope(
    val chainSeq: Long,
    val chainEntryB64: String,
    val hasDeviceHead: Boolean,
    val deviceSeq: Long,
    val deviceEntryB64: String,
    val head: StoredAuthorityHead,
  )

  private fun loadVerified(realmId: String, accountId: String): LoadedEnvelope? {
    val encrypted = backing.read(headKey(realmId, accountId)) ?: return null
    val raw = backing.open(encrypted, headAad(realmId, accountId))
    if (raw.isEmpty() || raw[0] != 0x01.toByte()) fail(Failure.HEADTAMPERED)
    @Suppress("UNCHECKED_CAST")
    val json =
      (runCatching { AuthorityJson.parse(String(raw, 1, raw.size - 1, Charsets.UTF_8)) }.getOrNull() as? Map<String, Any?>)
        ?: fail(Failure.HEADTAMPERED)
    if ((json["v"] as? Long) != 1L ||
      json["realm_id"] != realmId ||
      json["account_id"] != accountId
    ) {
      fail(Failure.HEADTAMPERED)
    }
    val chainB64 = json["chain_head_b64"] as? String ?: ""
    val hasDevice = json["has_device_head"] as? Boolean ?: false
    val deviceB64 = json["device_head_b64"] as? String ?: ""
    val chainBytes = runCatching { ConcordAuthorityCrypto.decodeCanonicalBase64(chainB64) }.getOrElse { fail(Failure.HEADTAMPERED) }
    val chainMeta = runCatching { parseChainMeta(chainBytes, realmId, accountId) }.getOrElse { fail(Failure.HEADTAMPERED) }
    if (chainMeta.seq != (json["chain_seq"] as? Long ?: -1L) ||
      chainMeta.entryB64 != (json["chain_head_entry_b64"] as? String ?: "")
    ) {
      fail(Failure.HEADTAMPERED)
    }
    var devSeq = 0L
    var devEntry = ""
    if (hasDevice) {
      val devBytes = runCatching { ConcordAuthorityCrypto.decodeCanonicalBase64(deviceB64) }.getOrElse { fail(Failure.HEADTAMPERED) }
      val devMeta = runCatching { parseDeviceMeta(devBytes, chainBytes, realmId, accountId) }.getOrElse { fail(Failure.HEADTAMPERED) }
      if (devMeta.seq != (json["device_seq"] as? Long ?: -1L) ||
        devMeta.entryB64 != (json["device_head_entry_b64"] as? String ?: "")
      ) {
        fail(Failure.HEADTAMPERED)
      }
      devSeq = devMeta.seq
      devEntry = devMeta.entryB64
    } else if (deviceB64.isNotEmpty()) {
      fail(Failure.HEADTAMPERED)
    }
    return LoadedEnvelope(
      chainSeq = chainMeta.seq,
      chainEntryB64 = chainMeta.entryB64,
      hasDeviceHead = hasDevice,
      deviceSeq = devSeq,
      deviceEntryB64 = devEntry,
      head =
        StoredAuthorityHead(
          chainHeadBase64 = chainB64,
          deviceHeadBase64 = if (hasDevice) deviceB64 else null,
          everEnrolled = json["ever_enrolled"] as? Boolean ?: false,
          pinBase64 = json["pin_b64"] as? String ?: "",
          acceptedPinBase64 = json["accepted_pin_b64"] as? String ?: "",
        ),
    )
  }

  fun loadHead(realmId: String, accountId: String): StoredAuthorityHead? {
    if (!ConcordAuthorityCrypto.isCanonicalUUID(realmId) || !ConcordAuthorityCrypto.isCanonicalUUID(accountId)) {
      fail(Failure.INVALIDINPUT)
    }
    return loadVerified(realmId, accountId)?.head
  }

  fun saveHead(
    realmId: String,
    accountId: String,
    chainHeadBase64: String,
    deviceHeadBase64: String?,
    everEnrolled: Boolean,
    pinBase64: String,
    acceptedPinBase64: String,
  ) {
    if (!ConcordAuthorityCrypto.isCanonicalUUID(realmId) || !ConcordAuthorityCrypto.isCanonicalUUID(accountId)) {
      fail(Failure.INVALIDINPUT)
    }
    val pinBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(pinBase64, allowEmpty = true)
    val acceptedBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(acceptedPinBase64, allowEmpty = true)
    if ((pinBytes.isNotEmpty() && pinBytes.size != 48) || (acceptedBytes.isNotEmpty() && acceptedBytes.size != 48)) {
      fail(Failure.INVALIDINPUT)
    }
    val chainBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(chainHeadBase64)
    val chainMeta = parseChainMeta(chainBytes, realmId, accountId)
    val hasDevice = !deviceHeadBase64.isNullOrEmpty()
    val devMeta =
      if (hasDevice && deviceHeadBase64 != null) {
        val devBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(deviceHeadBase64)
        parseDeviceMeta(devBytes, chainBytes, realmId, accountId)
      } else {
        null
      }

    // Fail closed on tampering; never overwrite tampered state.
    loadVerified(realmId, accountId)?.let { existing ->
      if (chainMeta.seq < existing.chainSeq) fail(Failure.ROLLBACKREFUSED)
      if (chainMeta.seq == existing.chainSeq && existing.chainSeq > 0L && chainMeta.entryB64 != existing.chainEntryB64) {
        fail(Failure.ROLLBACKREFUSED)
      }
      if (existing.hasDeviceHead) {
        if (!hasDevice || devMeta == null) fail(Failure.ROLLBACKREFUSED)
        if (devMeta.seq < existing.deviceSeq) fail(Failure.ROLLBACKREFUSED)
        if (devMeta.seq == existing.deviceSeq && existing.deviceSeq > 0L && devMeta.entryB64 != existing.deviceEntryB64) {
          fail(Failure.ROLLBACKREFUSED)
        }
      }
      if (existing.head.everEnrolled && !everEnrolled) fail(Failure.ROLLBACKREFUSED)
      if (existing.head.pinBase64.isNotEmpty() && pinBase64 != existing.head.pinBase64) {
        fail(Failure.ROLLBACKREFUSED)
      }
    }

    val devB64 = if (hasDevice) (deviceHeadBase64 ?: "") else ""
    val jsonStr =
      buildString {
        append("""{"v":1""")
        append(""","realm_id":${AuthorityJson.quote(realmId)}""")
        append(""","account_id":${AuthorityJson.quote(accountId)}""")
        append(""","chain_seq":${chainMeta.seq}""")
        append(""","chain_head_entry_b64":${AuthorityJson.quote(chainMeta.entryB64)}""")
        append(""","chain_head_b64":${AuthorityJson.quote(chainHeadBase64)}""")
        append(""","has_device_head":$hasDevice""")
        append(""","device_seq":${devMeta?.seq ?: 0L}""")
        append(""","device_head_entry_b64":${AuthorityJson.quote(devMeta?.entryB64 ?: "")}""")
        append(""","device_head_b64":${AuthorityJson.quote(devB64)}""")
        append(""","ever_enrolled":$everEnrolled""")
        append(""","pin_b64":${AuthorityJson.quote(pinBase64)}""")
        append(""","accepted_pin_b64":${AuthorityJson.quote(acceptedPinBase64)}""")
        append('}')
      }
    val plain = byteArrayOf(0x01) + jsonStr.toByteArray(Charsets.UTF_8)
    backing.write(headKey(realmId, accountId), backing.seal(plain, headAad(realmId, accountId)))
  }

  fun loadHighWater(realmId: String): RealmHighWater? {
    if (!ConcordAuthorityCrypto.isCanonicalUUID(realmId)) fail(Failure.INVALIDINPUT)
    val encrypted = backing.read(hwKey(realmId)) ?: return null
    val raw = backing.open(encrypted, hwAad(realmId))
    if (raw.isEmpty() || raw[0] != 0x01.toByte()) fail(Failure.HEADTAMPERED)
    @Suppress("UNCHECKED_CAST")
    val json =
      (runCatching { AuthorityJson.parse(String(raw, 1, raw.size - 1, Charsets.UTF_8)) }.getOrNull() as? Map<String, Any?>)
        ?: fail(Failure.HEADTAMPERED)
    val gen = json["gen"] as? Long ?: -1L
    val serial = json["serial"] as? Long ?: -1L
    val minValid = json["min_valid"] as? Long ?: -1L
    if ((json["v"] as? Long) != 1L ||
      json["realm_id"] != realmId ||
      gen < 0L || serial < 0L || minValid < 0L
    ) {
      fail(Failure.HEADTAMPERED)
    }
    return RealmHighWater(gen, serial, minValid)
  }

  fun saveHighWater(realmId: String, gen: Long, serial: Long, minValid: Long) {
    if (!ConcordAuthorityCrypto.isCanonicalUUID(realmId) || gen < 0L || serial < 0L || minValid < 0L) {
      fail(Failure.INVALIDINPUT)
    }
    loadHighWater(realmId)?.let { old ->
      val cmp =
        compareValuesBy(
          Triple(gen, serial, minValid),
          Triple(old.gen, old.serial, old.minValid),
          { it.first }, { it.second }, { it.third },
        )
      if (cmp < 0) fail(Failure.ROLLBACKREFUSED)
    }
    val jsonStr =
      """{"v":1,"realm_id":${AuthorityJson.quote(realmId)},"gen":$gen,"serial":$serial,"min_valid":$minValid}"""
    val plain = byteArrayOf(0x01) + jsonStr.toByteArray(Charsets.UTF_8)
    backing.write(hwKey(realmId), backing.seal(plain, hwAad(realmId)))
  }

  fun clearAll() = backing.clearAll()
}

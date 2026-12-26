package com.concordvoice.crypto

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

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
    if (!f.exists()) return null
    return try {
      AtomicFile(f).readFully()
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

  private fun exactLong(arr: JSONArray, index: Int): Long? {
    val v = arr.opt(index)
    if (v is Boolean || v !is Number) return null
    val l = v.toLong()
    return if (l.toDouble() == v.toDouble()) l else null
  }

  private fun parseChainMeta(chainBytes: ByteArray, realmId: String, accountId: String): ParsedChainMeta {
    val arr = runCatching { JSONArray(String(chainBytes, Charsets.UTF_8)) }.getOrElse { fail(Failure.INVALIDINPUT) }
    if (arr.length() != 16 ||
      arr.opt(0) != "concord-account-authority" ||
      exactLong(arr, 1) != 1L ||
      arr.opt(2) != "chain-head" ||
      arr.opt(3) != realmId ||
      arr.opt(4) != accountId
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val headResultB64 = arr.opt(5) as? String ?: fail(Failure.INVALIDINPUT)
    val seqIndex = arr.optJSONArray(12) ?: fail(Failure.INVALIDINPUT)
    val seqIndexLen = seqIndex.length().toLong()
    if (headResultB64.isEmpty()) {
      if (seqIndexLen != 0L) fail(Failure.INVALIDINPUT)
      return ParsedChainMeta(0L, "")
    }
    val headResultBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(headResultB64)
    val resArr = runCatching { JSONArray(String(headResultBytes, Charsets.UTF_8)) }.getOrElse { fail(Failure.INVALIDINPUT) }
    val resSeq = exactLong(resArr, 9) ?: fail(Failure.INVALIDINPUT)
    if (resArr.length() != 27 ||
      resArr.opt(0) != "concord-account-authority" ||
      exactLong(resArr, 1) != 1L ||
      resArr.opt(2) != "result" ||
      resArr.opt(3) != realmId ||
      resArr.opt(4) != accountId ||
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
    val arr = runCatching { JSONArray(String(deviceBytes, Charsets.UTF_8)) }.getOrElse { fail(Failure.INVALIDINPUT) }
    if (arr.length() != 11 ||
      arr.opt(0) != "concord-account-authority" ||
      exactLong(arr, 1) != 1L ||
      arr.opt(2) != "device-head" ||
      arr.opt(3) != realmId ||
      arr.opt(4) != accountId ||
      arr.opt(8) != expectedChainDigest
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val lastResB64 = arr.opt(6) as? String ?: fail(Failure.INVALIDINPUT)
    if (lastResB64.isEmpty()) return ParsedDeviceMeta(0L, "")
    val lastResBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(lastResB64)
    val drArr = runCatching { JSONArray(String(lastResBytes, Charsets.UTF_8)) }.getOrElse { fail(Failure.INVALIDINPUT) }
    val dseq = exactLong(drArr, 9) ?: fail(Failure.INVALIDINPUT)
    if (drArr.length() != 17 ||
      drArr.opt(0) != "concord-account-authority" ||
      exactLong(drArr, 1) != 1L ||
      drArr.opt(2) != "device-result" ||
      drArr.opt(3) != realmId ||
      drArr.opt(4) != accountId ||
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
    val json =
      runCatching { JSONObject(String(raw, 1, raw.size - 1, Charsets.UTF_8)) }
        .getOrElse { fail(Failure.HEADTAMPERED) }
    if (json.optInt("v", -1) != 1 ||
      json.optString("realm_id") != realmId ||
      json.optString("account_id") != accountId
    ) {
      fail(Failure.HEADTAMPERED)
    }
    val chainB64 = json.optString("chain_head_b64", "")
    val hasDevice = json.optBoolean("has_device_head", false)
    val deviceB64 = json.optString("device_head_b64", "")
    val chainBytes = runCatching { ConcordAuthorityCrypto.decodeCanonicalBase64(chainB64) }.getOrElse { fail(Failure.HEADTAMPERED) }
    val chainMeta = runCatching { parseChainMeta(chainBytes, realmId, accountId) }.getOrElse { fail(Failure.HEADTAMPERED) }
    if (chainMeta.seq != json.optLong("chain_seq", -1L) ||
      chainMeta.entryB64 != json.optString("chain_head_entry_b64", "")
    ) {
      fail(Failure.HEADTAMPERED)
    }
    var devSeq = 0L
    var devEntry = ""
    if (hasDevice) {
      val devBytes = runCatching { ConcordAuthorityCrypto.decodeCanonicalBase64(deviceB64) }.getOrElse { fail(Failure.HEADTAMPERED) }
      val devMeta = runCatching { parseDeviceMeta(devBytes, chainBytes, realmId, accountId) }.getOrElse { fail(Failure.HEADTAMPERED) }
      if (devMeta.seq != json.optLong("device_seq", -1L) ||
        devMeta.entryB64 != json.optString("device_head_entry_b64", "")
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
          everEnrolled = json.optBoolean("ever_enrolled", false),
          pinBase64 = json.optString("pin_b64", ""),
          acceptedPinBase64 = json.optString("accepted_pin_b64", ""),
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
      if (hasDevice) {
        val devBytes = ConcordAuthorityCrypto.decodeCanonicalBase64(deviceHeadBase64!!)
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

    val obj =
      JSONObject()
        .put("v", 1)
        .put("realm_id", realmId)
        .put("account_id", accountId)
        .put("chain_seq", chainMeta.seq)
        .put("chain_head_entry_b64", chainMeta.entryB64)
        .put("chain_head_b64", chainHeadBase64)
        .put("has_device_head", hasDevice)
        .put("device_seq", devMeta?.seq ?: 0L)
        .put("device_head_entry_b64", devMeta?.entryB64 ?: "")
        .put("device_head_b64", if (hasDevice) deviceHeadBase64 else "")
        .put("ever_enrolled", everEnrolled)
        .put("pin_b64", pinBase64)
        .put("accepted_pin_b64", acceptedPinBase64)
    val plain = byteArrayOf(0x01) + obj.toString().toByteArray(Charsets.UTF_8)
    backing.write(headKey(realmId, accountId), backing.seal(plain, headAad(realmId, accountId)))
  }

  fun loadHighWater(realmId: String): RealmHighWater? {
    if (!ConcordAuthorityCrypto.isCanonicalUUID(realmId)) fail(Failure.INVALIDINPUT)
    val encrypted = backing.read(hwKey(realmId)) ?: return null
    val raw = backing.open(encrypted, hwAad(realmId))
    if (raw.isEmpty() || raw[0] != 0x01.toByte()) fail(Failure.HEADTAMPERED)
    val json =
      runCatching { JSONObject(String(raw, 1, raw.size - 1, Charsets.UTF_8)) }
        .getOrElse { fail(Failure.HEADTAMPERED) }
    val gen = json.optLong("gen", -1L)
    val serial = json.optLong("serial", -1L)
    val minValid = json.optLong("min_valid", -1L)
    if (json.optInt("v", -1) != 1 ||
      json.optString("realm_id") != realmId ||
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
    val obj =
      JSONObject()
        .put("v", 1)
        .put("realm_id", realmId)
        .put("gen", gen)
        .put("serial", serial)
        .put("min_valid", minValid)
    val plain = byteArrayOf(0x01) + obj.toString().toByteArray(Charsets.UTF_8)
    backing.write(hwKey(realmId), backing.seal(plain, hwAad(realmId)))
  }

  fun clearAll() = backing.clearAll()
}

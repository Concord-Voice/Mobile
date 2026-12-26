package com.concordvoice.crypto

import java.math.BigInteger
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPrivateKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.RSAKeyGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

/** The exact same 23 cases as Swift ConcordCryptoError; JS sees E_CONCORD_CRYPTO_<name>. */
enum class Failure {
  INVALIDINPUT,
  KEYDERIVATIONFAILED,
  AUTHENTICATIONFAILED,
  RSAFAILURE,
  UNKNOWNHANDLE,
  WRONGKEYKIND,
  NOTFOUND,
  USERCANCELLED,
  INTERACTIONNOTALLOWED,
  KEYCHAINFAILURE,
  NOSECUREHARDWARE,
  NOBIOMETRICS,
  UNSUPPORTEDFORMAT,
  TOOLARGE,
  NETWORK,
  INVALIDUNICODE,
  WEAKPARAMETERS,
  WRONGREALM,
  INVALIDCONTEXT,
  ECFAILURE,
  CANCELLED,
  ROLLBACKREFUSED,
  HEADTAMPERED,
}

/** Carries only the case: never a cause, key material or a system message. */
class ConcordCryptoException(val failure: Failure) : Exception(failure.name)

internal fun fail(failure: Failure): Nothing = throw ConcordCryptoException(failure)

/** Argon2id reference C (Vendor/argon2) over JNI; see src/main/cpp/argon2_jni.c. */
internal object Argon2 {
  init {
    System.loadLibrary("concordargon2")
  }

  @JvmStatic
  external fun hash(t: Int, m: Int, p: Int, password: ByteArray, salt: ByteArray, outLen: Int): ByteArray?
}

/**
 * Desktop-compatible message crypto, matching client/desktop/src/renderer/utils/crypto/crypto.ts
 * and iOS ConcordCrypto.swift byte for byte. Every failure throws; no path returns partial output
 * or falls back to another algorithm. Zeroing is best-effort on the JVM.
 */
object ConcordCrypto {
  const val IV_LENGTH = 12
  const val TAG_LENGTH = 16
  const val KEY_LENGTH = 32
  const val RSA_BITS = 4096
  const val ARGON2_ITERATIONS = 3
  const val ARGON2_MEMORY_KIB = 64 * 1024
  const val ARGON2_LANES = 4
  const val ARGON2_MIN_SALT_LENGTH = 8
  const val PBKDF2_ITERATIONS = 600_000
  internal val PREFERENCES_DOMAIN_SEPARATOR = "concord-preferences-v1".toByteArray(Charsets.US_ASCII)

  private val random = SecureRandom()
  private val oaep =
    OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT)

  fun validateUnicodeScalars(value: String): String {
    var i = 0
    while (i < value.length) {
      val c = value[i]
      if (Character.isHighSurrogate(c)) {
        if (i + 1 >= value.length || !Character.isLowSurrogate(value[i + 1])) {
          fail(Failure.INVALIDUNICODE)
        }
        i += 2
      } else if (Character.isLowSurrogate(c)) {
        fail(Failure.INVALIDUNICODE)
      } else {
        i += 1
      }
    }
    return value
  }

  fun decodeCanonicalBase64(text: String, expectedLength: Int? = null): ByteArray {
    val decoded =
      try {
        Base64.getDecoder().decode(text)
      } catch (_: IllegalArgumentException) {
        fail(Failure.INVALIDINPUT)
      }
    if (Base64.getEncoder().encodeToString(decoded) != text) fail(Failure.INVALIDINPUT)
    if (expectedLength != null && decoded.size != expectedLength) fail(Failure.INVALIDINPUT)
    return decoded
  }

  fun base64UrlNoPad(bytes: ByteArray): String =
    Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

  fun hmacSha256(data: ByteArray, key: ByteArray): ByteArray =
    Mac.getInstance("HmacSHA256").run {
      init(SecretKeySpec(key, "HmacSHA256"))
      doFinal(data)
    }

  fun constantTimeEqual(a: ByteArray, b: ByteArray): Boolean = MessageDigest.isEqual(a, b)

  // MARK: Argon2id

  fun deriveArgon2idRaw(secret: ByteArray, salt: ByteArray): ByteArray {
    if (salt.size < ARGON2_MIN_SALT_LENGTH) fail(Failure.INVALIDINPUT)
    val key =
      Argon2.hash(ARGON2_ITERATIONS, ARGON2_MEMORY_KIB, ARGON2_LANES, secret, salt, KEY_LENGTH)
    if (key == null || key.size != KEY_LENGTH) fail(Failure.KEYDERIVATIONFAILED)
    return key
  }

  fun deriveArgon2id(password: String, salt: ByteArray): ByteArray {
    validateUnicodeScalars(password)
    val passwordBytes = password.toByteArray(Charsets.UTF_8)
    try {
      return deriveArgon2idRaw(passwordBytes, salt)
    } finally {
      passwordBytes.fill(0)
    }
  }

  // MARK: Legacy PBKDF2-HMAC-SHA256 (600,000 iterations — unlock only)

  fun derivePBKDF2(password: String, salt: ByteArray): ByteArray {
    validateUnicodeScalars(password)
    if (salt.size < ARGON2_MIN_SALT_LENGTH) fail(Failure.INVALIDINPUT)
    val chars = password.toCharArray()
    val spec = PBEKeySpec(chars, salt, PBKDF2_ITERATIONS, KEY_LENGTH * 8)
    try {
      val derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
      if (derived == null || derived.size != KEY_LENGTH) fail(Failure.KEYDERIVATIONFAILED)
      return derived
    } catch (_: GeneralSecurityException) {
      fail(Failure.KEYDERIVATIONFAILED)
    } finally {
      spec.clearPassword()
      chars.fill('\u0000')
    }
  }

  fun derivePreferencesKeyArgon2id(password: String, salt: ByteArray): ByteArray {
    val domainSalt = salt + PREFERENCES_DOMAIN_SEPARATOR
    try {
      return deriveArgon2id(password, domainSalt)
    } finally {
      domainSalt.fill(0)
    }
  }

  fun derivePreferencesKeyPBKDF2(password: String, salt: ByteArray): ByteArray {
    val domainSalt = salt + PREFERENCES_DOMAIN_SEPARATOR
    try {
      return derivePBKDF2(password, domainSalt)
    } finally {
      domainSalt.fill(0)
    }
  }

  fun randomBytes(count: Int): ByteArray = ByteArray(count).also(random::nextBytes)

  // MARK: AES-256-GCM, framed as 12-byte IV || ciphertext || 16-byte tag

  fun seal(plaintext: ByteArray, key: ByteArray): ByteArray = seal(plaintext, key, null)

  fun seal(plaintext: ByteArray, key: ByteArray, aad: ByteArray?): ByteArray {
    if (key.size != KEY_LENGTH) fail(Failure.INVALIDINPUT)
    val iv = randomBytes(IV_LENGTH)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_LENGTH * 8, iv))
    if (aad != null) cipher.updateAAD(aad)
    val sealed = iv + cipher.doFinal(plaintext)
    if (sealed.size != IV_LENGTH + plaintext.size + TAG_LENGTH) fail(Failure.INVALIDINPUT)
    return sealed
  }

  /** Internal deterministic-nonce seam ONLY for vector tests. Never exposed on the RN bridge. */
  internal fun sealWithNonce(plaintext: ByteArray, key: ByteArray, nonce: ByteArray, aad: ByteArray): ByteArray {
    if (key.size != KEY_LENGTH || nonce.size != IV_LENGTH) fail(Failure.INVALIDINPUT)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_LENGTH * 8, nonce))
    cipher.updateAAD(aad)
    return cipher.doFinal(plaintext)
  }

  fun open(blob: ByteArray, key: ByteArray): ByteArray = open(blob, key, null)

  fun open(blob: ByteArray, key: ByteArray, aad: ByteArray?): ByteArray {
    if (key.size != KEY_LENGTH || blob.size < IV_LENGTH + TAG_LENGTH) fail(Failure.INVALIDINPUT)
    try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(key, "AES"),
        GCMParameterSpec(TAG_LENGTH * 8, blob, 0, IV_LENGTH))
      if (aad != null) cipher.updateAAD(aad)
      return cipher.doFinal(blob, IV_LENGTH, blob.size - IV_LENGTH)
    } catch (_: GeneralSecurityException) {
      fail(Failure.AUTHENTICATIONFAILED)
    }
  }

  // MARK: RSA-OAEP-4096 / SHA-256 (MGF1-SHA-256), as WebCrypto

  fun generateRSAKeyPair(): KeyPair =
    try {
      KeyPairGenerator.getInstance("RSA")
        .apply { initialize(RSAKeyGenParameterSpec(RSA_BITS, RSAKeyGenParameterSpec.F4), random) }
        .generateKeyPair()
    } catch (_: GeneralSecurityException) {
      fail(Failure.RSAFAILURE)
    }

  fun rsaEncrypt(data: ByteArray, publicKey: PublicKey): ByteArray = rsa(Cipher.ENCRYPT_MODE, publicKey, data)

  fun rsaDecrypt(data: ByteArray, privateKey: PrivateKey): ByteArray =
    rsa(Cipher.DECRYPT_MODE, privateKey, data)

  private fun rsa(mode: Int, key: java.security.Key, data: ByteArray): ByteArray =
    try {
      Cipher.getInstance("RSA/ECB/OAEPPadding").run {
        init(mode, key, oaep)
        doFinal(data)
      }
    } catch (_: GeneralSecurityException) {
      fail(Failure.RSAFAILURE)
    }

  // MARK: WebCrypto key encodings (SPKI public, PKCS#8 private)

  fun spki(publicKey: PublicKey): ByteArray = publicKey.encoded ?: fail(Failure.RSAFAILURE)

  /** Derives canonical SPKI public key bytes directly from an RSA private key (CRT). */
  fun spki(privateKey: PrivateKey): ByteArray {
    if (privateKey !is java.security.interfaces.RSAPrivateCrtKey) fail(Failure.RSAFAILURE)
    val spec = java.security.spec.RSAPublicKeySpec(privateKey.modulus, privateKey.publicExponent)
    val publicKey =
      try {
        KeyFactory.getInstance("RSA").generatePublic(spec)
      } catch (_: GeneralSecurityException) {
        fail(Failure.RSAFAILURE)
      }
    return spki(publicKey)
  }

  fun publicKey(spki: ByteArray): PublicKey {
    val key =
      try {
        KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(spki))
      } catch (_: GeneralSecurityException) {
        fail(Failure.INVALIDINPUT)
      }
    if (key !is RSAPublicKey || key.modulus.bitLength() != RSA_BITS || !key.encoded.contentEquals(spki)) {
      fail(Failure.INVALIDINPUT)
    }
    return key
  }

  fun pkcs8(privateKey: PrivateKey): ByteArray = privateKey.encoded ?: fail(Failure.RSAFAILURE)

  fun privateKey(pkcs8: ByteArray): PrivateKey {
    val key =
      try {
        KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(pkcs8))
      } catch (_: GeneralSecurityException) {
        fail(Failure.INVALIDINPUT)
      }
    val encoded = key.encoded
    try {
      if (key !is RSAPrivateKey || key.modulus.bitLength() != RSA_BITS || !encoded.contentEquals(pkcs8)) {
        fail(Failure.INVALIDINPUT)
      }
    } finally {
      encoded?.fill(0)
    }
    return key
  }

  // MARK: Desktop flows

  fun unwrapPrivateKey(wrapped: ByteArray, wrappingKey: ByteArray): PrivateKey {
    val pkcs8 = open(wrapped, wrappingKey)
    try {
      return privateKey(pkcs8)
    } finally {
      pkcs8.fill(0)
    }
  }

  fun wrapPrivateKey(privateKey: PrivateKey, wrappingKey: ByteArray): ByteArray {
    val pkcs8 = pkcs8(privateKey)
    try {
      return seal(pkcs8, wrappingKey)
    } finally {
      pkcs8.fill(0)
    }
  }

  fun unwrapChannelKey(wrapped: ByteArray, privateKey: PrivateKey): ByteArray {
    val raw = rsaDecrypt(wrapped, privateKey)
    if (raw.size != KEY_LENGTH) {
      raw.fill(0)
      fail(Failure.INVALIDINPUT)
    }
    return raw
  }

  fun wrapChannelKey(channelKey: ByteArray, publicKey: PublicKey): ByteArray {
    if (channelKey.size != KEY_LENGTH) fail(Failure.INVALIDINPUT)
    return rsaEncrypt(channelKey, publicKey)
  }

  fun encryptMessage(plaintext: String, channelKey: ByteArray): ByteArray =
    seal(plaintext.toByteArray(Charsets.UTF_8), channelKey)

  fun decryptMessage(blob: ByteArray, channelKey: ByteArray): String = decodeStrictUtf8(open(blob, channelKey))

  fun encryptBlob(plaintextJson: String, preferencesKey: ByteArray): ByteArray =
    seal(plaintextJson.toByteArray(Charsets.UTF_8), preferencesKey)

  fun decryptBlob(blob: ByteArray, preferencesKey: ByteArray): String = decodeStrictUtf8(open(blob, preferencesKey))

  internal fun decodeStrictUtf8(bytes: ByteArray): String =
    try {
      Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes))
        .toString()
    } catch (_: CharacterCodingException) {
      fail(Failure.INVALIDINPUT)
    }
}

// MARK: - ADR-0051 Non-Media E2EE v1 (Pure-JVM Canonical JSON + Dormant Readers)

object ConcordNonmediaV1 {
  const val MAX_CONTEXT_BYTES = 4096
  const val MAX_DESCRIPTOR_BYTES = 256
  const val MAX_SAFE_INT = 9_007_199_254_740_991L
  const val PINNED_MEMORY_KIB = 65_536L
  const val PINNED_ITERATIONS = 3L
  const val PINNED_PARALLELISM = 4L

  private val UPGRADE_CHALLENGE_TAG = "concord-upgrade-challenge-v1\u0000".toByteArray(Charsets.US_ASCII)
  private val UPGRADE_SUBMISSION_TAG = "concord-upgrade-submission-v1\u0000".toByteArray(Charsets.US_ASCII)
  private val UPGRADE_PROOF_TAG = "concord-upgrade-proof-v1\u0000".toByteArray(Charsets.US_ASCII)
  private val LEGACY_LOGIN_TAG = "concord-legacy-login-v1\u0000".toByteArray(Charsets.US_ASCII)
  private val CREDENTIAL_ROOT_TAG = "concord-credential-root-v1\u0000".toByteArray(Charsets.US_ASCII)
  private val CREDENTIAL_BIND_TAG = "concord-credential-bind-v1\u0000".toByteArray(Charsets.US_ASCII)
  private val UUID_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

  val fieldNames: Map<String, List<String>> =
    mapOf(
      "message-v1" to listOf("realm", "scope", "scope_id", "message_id", "sender_id", "key_epoch", "content_kind"),
      "blob-v1" to listOf("realm", "account_id", "blob_purpose", "schema_version"),
      "account-ek-wrap-v1" to listOf("realm", "account_id", "key_purpose", "account_key_generation", "credential_generation"),
      "recovery-wrap-v1" to listOf("realm", "account_id", "key_purpose", "recovery_purpose", "recovery_key_generation", "account_key_generation"),
      "recovery-prefs-wrap-v1" to listOf("realm", "account_id", "key_purpose", "recovery_purpose", "recovery_key_generation", "credential_generation"),
      "attachment-v4" to listOf("realm", "scope", "scope_id", "file_id", "uploader_id", "key_epoch", "file_nonce_b64", "flags", "chunk_index", "total_chunks", "chunk_size"),
      "channel-key-capsule-v1" to listOf("realm", "scope", "scope_id", "key_epoch", "recipient_id", "recipient_key_generation", "distributor_id", "distributor_root_digest_b64"),
    )

  data class CredentialDescriptor(
    val realm: String,
    val subjectBase64: String,
    val subject: ByteArray,
    val generation: Long,
    val saltBase64: String,
    val salt: ByteArray,
    val mKib: Long,
    val t: Long,
    val p: Long,
  )

  data class DerivedSplitCredential(
    val authProofBase64Url: String,
    val wrapKey: ByteArray,
    val preferencesKey: ByteArray,
  )

  data class AttachmentV4Base(
    val realm: String,
    val scope: String,
    val scopeId: String,
    val fileId: String,
    val uploaderId: String,
    val keyEpoch: Long,
  )

  /** Minimal strict JSON array encoder (strings + non-negative integers only, no solidus escaping). */
  internal fun encodeCanonicalArray(items: List<Any>): ByteArray {
    val sb = StringBuilder("[")
    items.forEachIndexed { idx, item ->
      if (idx > 0) sb.append(',')
      when (item) {
        is String -> {
          sb.append('"')
          for (ch in item) {
            if (ch == '"' || ch == '\\' || ch.code < 0x20) fail(Failure.INVALIDCONTEXT)
            sb.append(ch)
          }
          sb.append('"')
        }
        is Number -> {
          val v = exactInt(item) ?: fail(Failure.INVALIDCONTEXT)
          if (v < 0) fail(Failure.INVALIDCONTEXT)
          sb.append(v)
        }
        else -> fail(Failure.INVALIDCONTEXT)
      }
    }
    sb.append(']')
    return sb.toString().toByteArray(Charsets.US_ASCII)
  }

  /** Minimal strict JSON array parser (strings + unpadded non-negative integers only, no whitespace/escapes). */
  internal fun parseCanonicalArray(data: ByteArray): List<Any> {
    val text = ConcordCrypto.decodeStrictUtf8(data)
    if (text.length < 2 || text.first() != '[' || text.last() != ']') fail(Failure.INVALIDCONTEXT)
    val result = mutableListOf<Any>()
    var i = 1
    val end = text.length - 1
    if (i == end) return result
    while (true) {
      if (i >= end) fail(Failure.INVALIDCONTEXT)
      val ch = text[i]
      if (ch == '"') {
        val start = i + 1
        var close = start
        while (close < end && text[close] != '"') {
          if (text[close] == '\\' || text[close].code < 0x20) fail(Failure.INVALIDCONTEXT)
          close++
        }
        if (close >= end) fail(Failure.INVALIDCONTEXT)
        result.add(text.substring(start, close))
        i = close + 1
      } else if (ch in '0'..'9') {
        val start = i
        while (i < end && text[i] in '0'..'9') i++
        val numText = text.substring(start, i)
        if (numText.length > 1 && numText[0] == '0') fail(Failure.INVALIDCONTEXT)
        val parsed = numText.toLongOrNull() ?: fail(Failure.INVALIDCONTEXT)
        result.add(parsed)
      } else {
        fail(Failure.INVALIDCONTEXT)
      }
      if (i == end) break
      if (text[i] != ',') fail(Failure.INVALIDCONTEXT)
      i++
    }
    return result
  }

  internal fun exactInt(value: Any?): Long? {
    if (value is Boolean) return null
    val n = value as? Number ?: return null
    val d = n.toDouble()
    if (!d.isFinite()) return null
    return when (n) {
      is Long, is Int, is Short, is Byte -> n.toLong()
      is Double, is Float -> if (d % 1.0 == 0.0 && d >= 0.0 && d <= MAX_SAFE_INT.toDouble()) d.toLong() else null
      else -> null
    }
  }

  fun canonicalUuid(value: Any?): Boolean = value is String && UUID_RE.matches(value)

  fun encodeContext(tag: String, fields: List<Any>): ByteArray {
    if (!validContext(tag, fields)) fail(Failure.INVALIDCONTEXT)
    val bytes = encodeCanonicalArray(listOf("concord-e2ee-context", 1L, tag) + fields)
    if (bytes.size > MAX_CONTEXT_BYTES) fail(Failure.INVALIDCONTEXT)
    return bytes
  }

  fun parseContext(data: ByteArray): Pair<String, List<Any>> {
    if (data.size > MAX_CONTEXT_BYTES) fail(Failure.INVALIDCONTEXT)
    val arr = parseCanonicalArray(data)
    if (arr.size < 3 || arr[0] != "concord-e2ee-context" || exactInt(arr[1]) != 1L) {
      fail(Failure.INVALIDCONTEXT)
    }
    val tag = arr[2] as? String ?: fail(Failure.INVALIDCONTEXT)
    val names = fieldNames[tag] ?: fail(Failure.INVALIDCONTEXT)
    if (arr.size != names.size + 3) fail(Failure.INVALIDCONTEXT)
    val suffix = arr.subList(3, arr.size)
    if (!encodeCanonicalArray(arr).contentEquals(data) || !validContext(tag, suffix)) {
      fail(Failure.INVALIDCONTEXT)
    }
    return tag to suffix
  }

  fun validContext(tag: String, fields: List<Any>): Boolean {
    val names = fieldNames[tag] ?: return false
    if (names.size != fields.size) return false
    return names.indices.all { idx -> validField(tag, names, fields, names[idx], fields[idx]) }
  }

  private fun validField(tag: String, names: List<String>, fields: List<Any>, name: String, value: Any): Boolean =
    when (name) {
      "scope" -> value == "channel" || value == "dm"
      "content_kind" -> value == "message-body"
      "blob_purpose" -> value in listOf("preferences", "saved_gifs", "friend_organization", "presence_overrides")
      "key_purpose" ->
        value == (if (tag == "recovery-prefs-wrap-v1") "preferences-aes256-gcm" else "account-rsa-oaep4096-pss-sha256")
      "recovery_purpose" -> value == "user-account-recovery-key"
      "schema_version" -> exactInt(value) == 1L
      "flags" -> exactInt(value) == 0L
      "chunk_size" -> exactInt(value) == ConcordAttachment.CHUNK_SIZE
      "total_chunks" -> (exactInt(value) ?: -1L) in 1L..10_000L
      "chunk_index" -> {
        val total = exactInt(fields[names.indexOf("total_chunks")]) ?: 0L
        (exactInt(value) ?: -1L) in 0L until total
      }
      "file_nonce_b64" -> value is String && runCatching { ConcordCrypto.decodeCanonicalBase64(value, 16) }.isSuccess
      "distributor_root_digest_b64" ->
        value is String && runCatching { ConcordCrypto.decodeCanonicalBase64(value, 48) }.isSuccess
      else ->
        if (name == "key_epoch" || name.endsWith("generation")) {
          (exactInt(value) ?: -1L) in 1L..MAX_SAFE_INT
        } else {
          canonicalUuid(value)
        }
    }

  fun parseCredentialDescriptor(descriptorData: ByteArray, authenticatedRealm: String? = null): CredentialDescriptor {
    if (descriptorData.size > MAX_DESCRIPTOR_BYTES) fail(Failure.INVALIDCONTEXT)
    val arr = parseCanonicalArray(descriptorData)
    if (arr.size != 8 || arr[0] != "split-auth-wrap-v1" || !canonicalUuid(arr[1])) {
      fail(Failure.INVALIDCONTEXT)
    }
    val realm = arr[1] as String
    val subjectText = arr[2] as? String ?: fail(Failure.INVALIDCONTEXT)
    val subject = runCatching { ConcordCrypto.decodeCanonicalBase64(subjectText, 32) }.getOrNull() ?: fail(Failure.INVALIDCONTEXT)
    val generation = exactInt(arr[3]) ?: fail(Failure.INVALIDCONTEXT)
    if (generation !in 1L..MAX_SAFE_INT) fail(Failure.INVALIDCONTEXT)
    val saltText = arr[4] as? String ?: fail(Failure.INVALIDCONTEXT)
    val salt = runCatching { ConcordCrypto.decodeCanonicalBase64(saltText, 16) }.getOrNull() ?: fail(Failure.INVALIDCONTEXT)
    val mKib = exactInt(arr[5]) ?: fail(Failure.INVALIDCONTEXT)
    val t = exactInt(arr[6]) ?: fail(Failure.INVALIDCONTEXT)
    val p = exactInt(arr[7]) ?: fail(Failure.INVALIDCONTEXT)
    if (!encodeCanonicalArray(arr).contentEquals(descriptorData)) fail(Failure.INVALIDCONTEXT)
    if (mKib != PINNED_MEMORY_KIB || t != PINNED_ITERATIONS || p != PINNED_PARALLELISM) {
      fail(Failure.WEAKPARAMETERS)
    }
    if (authenticatedRealm != null && realm != authenticatedRealm) fail(Failure.WRONGREALM)
    return CredentialDescriptor(realm, subjectText, subject, generation, saltText, salt, mKib, t, p)
  }

  private fun expand(prk: ByteArray, label: String): ByteArray =
    ConcordCrypto.hmacSha256(label.toByteArray(Charsets.US_ASCII) + byteArrayOf(0, 1), prk)

  fun deriveSplitCredential(
    password: String,
    descriptor: CredentialDescriptor,
    deriveArgon2: (String, ByteArray) -> ByteArray = ConcordCrypto::deriveArgon2id,
  ): DerivedSplitCredential {
    if (descriptor.mKib != PINNED_MEMORY_KIB || descriptor.t != PINNED_ITERATIONS || descriptor.p != PINNED_PARALLELISM) {
      fail(Failure.WEAKPARAMETERS)
    }
    val root = deriveArgon2(password, descriptor.salt + CREDENTIAL_ROOT_TAG)
    try {
      val genBytes = ByteBuffer.allocate(8).order(ByteOrder.BIG_ENDIAN).putLong(descriptor.generation).array()
      val bind = CREDENTIAL_BIND_TAG + descriptor.realm.toByteArray(Charsets.US_ASCII) + descriptor.subject + genBytes
      val prk = ConcordCrypto.hmacSha256(root, bind)
      try {
        val auth = expand(prk, "concord-auth-secret-v1")
        val authEncoded =
          try {
            ConcordCrypto.base64UrlNoPad(auth)
          } finally {
            auth.fill(0)
          }
        val wrap = expand(prk, "concord-wrap-key-v1")
        val prefs = expand(prk, "concord-prefs-key-v1")
        return DerivedSplitCredential(authEncoded, wrap, prefs)
      } finally {
        prk.fill(0)
      }
    } finally {
      root.fill(0)
    }
  }

  fun computeLegacyLoginProof(
    password: String,
    mKib: Long,
    t: Long,
    p: Long,
    legacySalt: ByteArray,
    realm: String,
    subject: ByteArray,
    emailUtf8: ByteArray,
    nonce: ByteArray,
    deriveArgon2: (String, ByteArray) -> ByteArray = ConcordCrypto::deriveArgon2id,
  ): ByteArray {
    if (mKib != PINNED_MEMORY_KIB || t != PINNED_ITERATIONS || p != PINNED_PARALLELISM) {
      fail(Failure.WEAKPARAMETERS)
    }
    if (legacySalt.size != 16 || !canonicalUuid(realm) || subject.size != 32 || nonce.size != 32) {
      fail(Failure.INVALIDCONTEXT)
    }
    val verifier = deriveArgon2(password, legacySalt)
    try {
      val emailDigest = ConcordCrypto.sha256(emailUtf8)
      val message = LEGACY_LOGIN_TAG + realm.toByteArray(Charsets.US_ASCII) + subject + emailDigest + nonce
      return ConcordCrypto.hmacSha256(message, verifier)
    } finally {
      verifier.fill(0)
    }
  }

  fun openUpgradeChallenge(challengeCiphertext: ByteArray, ticket: ByteArray, privateKey: PrivateKey): ByteArray {
    if (ticket.size != 32) fail(Failure.INVALIDINPUT)
    val opened = ConcordCrypto.rsaDecrypt(challengeCiphertext, privateKey)
    try {
      val expectedLen = UPGRADE_CHALLENGE_TAG.size + 32 + 32
      if (opened.size != expectedLen || !opened.copyOfRange(0, UPGRADE_CHALLENGE_TAG.size).contentEquals(UPGRADE_CHALLENGE_TAG)) {
        fail(Failure.AUTHENTICATIONFAILED)
      }
      val ticketDigest = ConcordCrypto.sha256(ticket)
      val embedded = opened.copyOfRange(UPGRADE_CHALLENGE_TAG.size, UPGRADE_CHALLENGE_TAG.size + 32)
      if (!ConcordCrypto.constantTimeEqual(embedded, ticketDigest)) fail(Failure.AUTHENTICATIONFAILED)
      return opened.copyOfRange(UPGRADE_CHALLENGE_TAG.size + 32, expectedLen)
    } finally {
      opened.fill(0)
    }
  }

  fun validSubmission(fields: List<ByteArray>): Boolean {
    if (fields.size != 14) return false
    return (4 until 14 step 2).all { i ->
      val text = runCatching { String(fields[i], Charsets.US_ASCII) }.getOrNull() ?: return@all false
      val version = text.toLongOrNull() ?: return@all false
      version.toString() == text && version in 0L..MAX_SAFE_INT && (version != 0L || fields[i + 1].isEmpty())
    }
  }

  fun computeUpgradeProof(secret: ByteArray, ticket: ByteArray, submissionFields: List<ByteArray>): ByteArray {
    if (ticket.size != 32 || !validSubmission(submissionFields)) fail(Failure.INVALIDINPUT)
    val out = ArrayList<Byte>(UPGRADE_SUBMISSION_TAG.size + submissionFields.sumOf { 4 + it.size })
    UPGRADE_SUBMISSION_TAG.forEach { out.add(it) }
    for (field in submissionFields) {
      val len = ByteBuffer.allocate(4).order(ByteOrder.BIG_ENDIAN).putInt(field.size).array()
      len.forEach { out.add(it) }
      field.forEach { out.add(it) }
    }
    val submissionDigest = ConcordCrypto.sha256(out.toByteArray())
    val ticketDigest = ConcordCrypto.sha256(ticket)
    return ConcordCrypto.hmacSha256(UPGRADE_PROOF_TAG + ticketDigest + submissionDigest, secret)
  }

  fun openTextEnvelope(
    format: String,
    envelope: String,
    key: ByteArray,
    expectedTag: String,
    expectedFields: List<Any>,
  ): ByteArray {
    val prefix =
      when (format) {
        "m1" -> if (expectedTag == "message-v1") "m1:" else fail(Failure.INVALIDCONTEXT)
        "b1" -> if (expectedTag == "blob-v1") "b1:" else fail(Failure.INVALIDCONTEXT)
        "ek1" -> if (expectedTag == "account-ek-wrap-v1") "ek1:" else fail(Failure.INVALIDCONTEXT)
        "rw1-private" -> if (expectedTag == "recovery-wrap-v1") "rw1:" else fail(Failure.INVALIDCONTEXT)
        "rw1-preferences" -> if (expectedTag == "recovery-prefs-wrap-v1") "rw1:" else fail(Failure.INVALIDCONTEXT)
        else -> fail(Failure.INVALIDCONTEXT)
      }
    val aad = encodeContext(expectedTag, expectedFields)
    if (!envelope.startsWith(prefix)) fail(Failure.INVALIDCONTEXT)
    val payload =
      runCatching { ConcordCrypto.decodeCanonicalBase64(envelope.substring(prefix.length)) }
        .getOrNull() ?: fail(Failure.INVALIDCONTEXT)
    if (payload.size < ConcordCrypto.IV_LENGTH + ConcordCrypto.TAG_LENGTH) fail(Failure.INVALIDCONTEXT)
    return ConcordCrypto.open(payload, key, aad)
  }
}

// MARK: - Recovery Key & Trusted Device Recovery v2 (P-384 ECDH)

object ConcordRecovery {
  private const val BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
  private val TDR_ENCRYPTION_INFO = "concord-trusted-device-recovery/v2/encryption".toByteArray(Charsets.US_ASCII)
  private val TDR_FINGERPRINT_INFO = "concord-trusted-device-recovery/v2/fingerprint".toByteArray(Charsets.US_ASCII)
  const val TDR_ENVELOPE_VERSION: Byte = 0x02
  const val TDR_MIN_ENVELOPE_BYTES = 30
  const val TDR_MAX_ENVELOPE_BYTES = 8192
  const val TDR_MAX_PAYLOAD_CHARS = 10_924

  fun base58Encode(bytes: ByteArray): String {
    var leadingZeros = 0
    while (leadingZeros < bytes.size && bytes[leadingZeros] == 0.toByte()) leadingZeros++
    var num = BigInteger(1, bytes)
    val fiftyEight = BigInteger.valueOf(58)
    val sb = StringBuilder()
    while (num > BigInteger.ZERO) {
      val (q, r) = num.divideAndRemainder(fiftyEight)
      sb.append(BASE58_ALPHABET[r.toInt()])
      num = q
    }
    repeat(leadingZeros) { sb.append(BASE58_ALPHABET[0]) }
    return sb.reverse().toString()
  }

  fun base58Decode(text: String): ByteArray {
    var leadingOnes = 0
    while (leadingOnes < text.length && text[leadingOnes] == '1') leadingOnes++
    var num = BigInteger.ZERO
    val fiftyEight = BigInteger.valueOf(58)
    for (ch in text) {
      val idx = BASE58_ALPHABET.indexOf(ch)
      if (idx < 0) fail(Failure.INVALIDINPUT)
      num = num.multiply(fiftyEight).add(BigInteger.valueOf(idx.toLong()))
    }
    val raw = if (num == BigInteger.ZERO) ByteArray(0) else num.toByteArray()
    val trimmed = if (raw.isNotEmpty() && raw[0] == 0.toByte()) raw.copyOfRange(1, raw.size) else raw
    return ByteArray(leadingOnes) + trimmed
  }

  fun generateRecoveryKey(): String {
    val raw = ConcordCrypto.randomBytes(32)
    try {
      return base58Encode(raw).chunked(5).joinToString("-")
    } finally {
      raw.fill(0)
    }
  }

  fun parseRecoveryKey(key: String): ByteArray {
    val cleaned = key.filterNot { it.isWhitespace() || it == '-' }
    val bytes = base58Decode(cleaned)
    if (bytes.size != 32) {
      bytes.fill(0)
      fail(Failure.INVALIDINPUT)
    }
    return bytes
  }

  data class WrappedRecoveryKeys(
    val wrappedPrivateKey: ByteArray,
    val privateKeySalt: ByteArray,
    val wrappedPreferencesKey: ByteArray?,
    val preferencesKeySalt: ByteArray?,
  )

  fun wrapKeysWithRecoveryKey(
    privateKey: PrivateKey,
    preferencesKey: ByteArray?,
    recoveryKeyBase58: String,
    deriveRaw: (ByteArray, ByteArray) -> ByteArray = ConcordCrypto::deriveArgon2idRaw,
  ): WrappedRecoveryKeys {
    val recoveryBytes = parseRecoveryKey(recoveryKeyBase58)
    try {
      val privSalt = ConcordCrypto.randomBytes(16)
      val privWrapKey = deriveRaw(recoveryBytes, privSalt)
      val wrappedPriv =
        try {
          ConcordCrypto.wrapPrivateKey(privateKey, privWrapKey)
        } finally {
          privWrapKey.fill(0)
        }
      if (preferencesKey != null) {
        val prefsSalt = ConcordCrypto.randomBytes(16)
        val prefsWrapKey = deriveRaw(recoveryBytes, prefsSalt)
        val wrappedPrefs =
          try {
            ConcordCrypto.seal(preferencesKey, prefsWrapKey)
          } finally {
            prefsWrapKey.fill(0)
          }
        return WrappedRecoveryKeys(wrappedPriv, privSalt, wrappedPrefs, prefsSalt)
      }
      return WrappedRecoveryKeys(wrappedPriv, privSalt, null, null)
    } finally {
      recoveryBytes.fill(0)
    }
  }

  fun unwrapKeysWithRecoveryKey(
    wrappedPrivateKey: ByteArray,
    privateKeySalt: ByteArray,
    wrappedPreferencesKey: ByteArray?,
    preferencesKeySalt: ByteArray?,
    recoveryKeyBase58: String,
    deriveRaw: (ByteArray, ByteArray) -> ByteArray = ConcordCrypto::deriveArgon2idRaw,
  ): Triple<PrivateKey, ByteArray?, ByteArray> {
    val recoveryBytes = parseRecoveryKey(recoveryKeyBase58)
    try {
      val privWrapKey = deriveRaw(recoveryBytes, privateKeySalt)
      val privateKey =
        try {
          ConcordCrypto.unwrapPrivateKey(wrappedPrivateKey, privWrapKey)
        } finally {
          privWrapKey.fill(0)
        }
      val spki = ConcordCrypto.spki(privateKey)
      if (wrappedPreferencesKey != null && preferencesKeySalt != null) {
        val prefsWrapKey = deriveRaw(recoveryBytes, preferencesKeySalt)
        val prefs =
          try {
            ConcordCrypto.open(wrappedPreferencesKey, prefsWrapKey)
          } finally {
            prefsWrapKey.fill(0)
          }
        if (prefs.size != ConcordCrypto.KEY_LENGTH) {
          prefs.fill(0)
          fail(Failure.INVALIDINPUT)
        }
        return Triple(privateKey, prefs, spki)
      }
      return Triple(privateKey, null, spki)
    } finally {
      recoveryBytes.fill(0)
    }
  }

  // MARK: TDR v2 (P-384 ECDH)

  private fun p384Spec(): ECParameterSpec =
    AlgorithmParameters.getInstance("EC").run {
      init(ECGenParameterSpec("secp384r1"))
      getParameterSpec(ECParameterSpec::class.java)
    }

  private fun padFixed(value: BigInteger, length: Int): ByteArray {
    val raw = value.toByteArray()
    return when {
      raw.size == length -> raw
      raw.size == length + 1 && raw[0] == 0.toByte() -> raw.copyOfRange(1, raw.size)
      raw.size < length -> ByteArray(length - raw.size) + raw
      else -> fail(Failure.ECFAILURE)
    }
  }

  fun encodeP384PublicKeyX963(publicKey: ECPublicKey): ByteArray =
    byteArrayOf(0x04) + padFixed(publicKey.w.affineX, 48) + padFixed(publicKey.w.affineY, 48)

  fun decodeP384PublicKeyX963(raw: ByteArray): ECPublicKey {
    if (raw.size != 97 || raw[0] != 0x04.toByte()) fail(Failure.INVALIDINPUT)
    val x = BigInteger(1, raw.copyOfRange(1, 49))
    val y = BigInteger(1, raw.copyOfRange(49, 97))
    val spec = p384Spec()
    // Explicit on-curve check for secp384r1: y^2 == x^3 + a*x + b (mod p).
    val p = (spec.curve.field as java.security.spec.ECFieldFp).p
    if (x >= p || y >= p) fail(Failure.INVALIDINPUT)
    val lhs = y.modPow(BigInteger.valueOf(2), p)
    val rhs = x.modPow(BigInteger.valueOf(3), p).add(spec.curve.a.multiply(x)).add(spec.curve.b).mod(p)
    if (lhs != rhs) fail(Failure.INVALIDINPUT)
    return try {
      KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), spec)) as ECPublicKey
    } catch (_: GeneralSecurityException) {
      fail(Failure.INVALIDINPUT)
    }
  }

  fun generateP384KeyPair(): Triple<PrivateKey, ByteArray, ByteArray> {
    val kp =
      try {
        KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp384r1")) }.generateKeyPair()
      } catch (_: GeneralSecurityException) {
        fail(Failure.ECFAILURE)
      }
    val pub = encodeP384PublicKeyX963(kp.public as ECPublicKey)
    return Triple(kp.private, pub, ConcordCrypto.randomBytes(32))
  }

  fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
    val prk = ConcordCrypto.hmacSha256(ikm, salt)
    try {
      var prev = ByteArray(0)
      val out = ByteArray(length)
      var offset = 0
      var counter = 1
      while (offset < length) {
        val block = ConcordCrypto.hmacSha256(prev + info + byteArrayOf(counter.toByte()), prk)
        val take = minOf(block.size, length - offset)
        block.copyInto(out, offset, 0, take)
        offset += take
        prev = block
        counter++
      }
      return out
    } finally {
      prk.fill(0)
    }
  }

  fun formatFingerprint(bytes: ByteArray): String =
    bytes.joinToString("") { "%02X".format(it) }.chunked(4).joinToString(" ")

  data class TdrSession(val encryptionKey: ByteArray, val transcriptHash: ByteArray, val fingerprint: String)

  fun deriveTdrSession(
    privateKey: PrivateKey,
    peerPublicKeyX963: ByteArray,
    canonicalTranscript: ByteArray,
  ): TdrSession {
    val peer = decodeP384PublicKeyX963(peerPublicKeyX963)
    val shared =
      try {
        KeyAgreement.getInstance("ECDH").run {
          init(privateKey)
          doPhase(peer, true)
          generateSecret()
        }
      } catch (_: GeneralSecurityException) {
        fail(Failure.ECFAILURE)
      }
    try {
      val hash = ConcordCrypto.sha256(canonicalTranscript)
      val encKey = hkdfSha256(shared, hash, TDR_ENCRYPTION_INFO, 32)
      val fpBytes = hkdfSha256(shared, hash, TDR_FINGERPRINT_INFO, 16)
      val fp = formatFingerprint(fpBytes)
      fpBytes.fill(0)
      return TdrSession(encKey, hash, fp)
    } finally {
      shared.fill(0)
    }
  }

  fun encryptTdrApproval(pkcs8: ByteArray, sessionKey: ByteArray, transcriptHash: ByteArray): ByteArray {
    if (transcriptHash.size != 32) fail(Failure.INVALIDINPUT)
    val envelope = byteArrayOf(TDR_ENVELOPE_VERSION) + ConcordCrypto.seal(pkcs8, sessionKey, transcriptHash)
    if (envelope.size !in TDR_MIN_ENVELOPE_BYTES..TDR_MAX_ENVELOPE_BYTES) fail(Failure.INVALIDINPUT)
    return envelope
  }

  internal fun encryptTdrApprovalWithIv(
    pkcs8: ByteArray,
    sessionKey: ByteArray,
    transcriptHash: ByteArray,
    iv: ByteArray,
  ): ByteArray {
    if (transcriptHash.size != 32 || iv.size != ConcordCrypto.IV_LENGTH) fail(Failure.INVALIDINPUT)
    return byteArrayOf(TDR_ENVELOPE_VERSION) + iv + ConcordCrypto.sealWithNonce(pkcs8, sessionKey, iv, transcriptHash)
  }

  fun decryptTdrApproval(envelope: ByteArray, sessionKey: ByteArray, transcriptHash: ByteArray): ByteArray {
    if (transcriptHash.size != 32 || envelope.size !in TDR_MIN_ENVELOPE_BYTES..TDR_MAX_ENVELOPE_BYTES || envelope[0] != TDR_ENVELOPE_VERSION) {
      fail(Failure.INVALIDINPUT)
    }
    return ConcordCrypto.open(envelope.copyOfRange(1, envelope.size), sessionKey, transcriptHash)
  }
}

// MARK: - ADR-0050 DPoP JWS Formatter & DER->P1363 Converter (Pure JVM)

object ConcordDPoP {
  const val MAX_PROOF_LENGTH = 2048

  fun padTo32(bytes: ByteArray): ByteArray {
    val start = if (bytes.size > 32 && bytes[0] == 0.toByte()) 1 else 0
    val significant = bytes.copyOfRange(start, bytes.size)
    if (significant.size > 32) fail(Failure.ECFAILURE)
    return ByteArray(32 - significant.size) + significant
  }

  /** Strict ASN.1 DER SEQUENCE { INTEGER r, INTEGER s } -> 64-byte IEEE P1363 R || S. */
  fun derToP1363(der: ByteArray): ByteArray {
    if (der.size < 8 || der[0] != 0x30.toByte()) fail(Failure.ECFAILURE)
    var idx = 1
    var seqLen = der[idx++].toInt() and 0xff
    if (seqLen and 0x80 != 0) {
      val lenBytes = seqLen and 0x7f
      if (lenBytes != 1 || idx >= der.size) fail(Failure.ECFAILURE)
      seqLen = der[idx++].toInt() and 0xff
    }
    if (idx + seqLen != der.size) fail(Failure.ECFAILURE)
    if (idx >= der.size || der[idx++] != 0x02.toByte()) fail(Failure.ECFAILURE)
    val rLen = der[idx++].toInt() and 0xff
    if (rLen < 1 || idx + rLen > der.size) fail(Failure.ECFAILURE)
    val r = der.copyOfRange(idx, idx + rLen)
    idx += rLen
    if (idx >= der.size || der[idx++] != 0x02.toByte()) fail(Failure.ECFAILURE)
    val sLen = der[idx++].toInt() and 0xff
    if (sLen < 1 || idx + sLen != der.size) fail(Failure.ECFAILURE)
    val s = der.copyOfRange(idx, idx + sLen)
    return padTo32(r) + padTo32(s)
  }

  fun jwkThumbprint(rawPublicKey64: ByteArray): Triple<String, String, String> {
    if (rawPublicKey64.size != 64) fail(Failure.ECFAILURE)
    val x = ConcordCrypto.base64UrlNoPad(rawPublicKey64.copyOfRange(0, 32))
    val y = ConcordCrypto.base64UrlNoPad(rawPublicKey64.copyOfRange(32, 64))
    val canonical = """{"crv":"P-256","kty":"EC","x":"$x","y":"$y"}"""
    val jkt = ConcordCrypto.base64UrlNoPad(ConcordCrypto.sha256(canonical.toByteArray(Charsets.US_ASCII)))
    return Triple(x, y, jkt)
  }

  fun validateTarget(method: String, url: String) {
    if (method != "POST" || url.contains('?') || url.contains('#')) fail(Failure.INVALIDINPUT)
    if (url.any { it.code < 0x20 || it == '"' || it == '\\' }) fail(Failure.INVALIDINPUT)
    val parsed = runCatching { URI(url) }.getOrNull() ?: fail(Failure.INVALIDINPUT)
    val host = parsed.host
    val schemeOk =
      parsed.scheme == "https" ||
        (parsed.scheme == "http" && (host == "localhost" || host == "127.0.0.1"))
    if (!schemeOk || host.isNullOrEmpty() || parsed.rawUserInfo != null) {
      fail(Failure.INVALIDINPUT)
    }
  }

  fun formatProof(
    rawPublicKey64: ByteArray,
    method: String,
    url: String,
    refreshToken: String?,
    iatSeconds: Long,
    jti: String,
    sign: (ByteArray) -> ByteArray,
  ): String {
    validateTarget(method, url)
    if (jti.isEmpty() || jti.length > 64) fail(Failure.INVALIDINPUT)
    val (x, y, _) = jwkThumbprint(rawPublicKey64)
    val header = """{"alg":"ES256","jwk":{"crv":"P-256","kty":"EC","x":"$x","y":"$y"},"typ":"dpop+jwt"}"""
    val rthPart =
      if (refreshToken != null) {
        val rth = ConcordCrypto.base64UrlNoPad(ConcordCrypto.sha256(refreshToken.toByteArray(Charsets.UTF_8)))
        ""","rth":"$rth""""
      } else {
        ""
      }
    val claims = """{"htm":"$method","htu":"$url","iat":$iatSeconds,"jti":"$jti"$rthPart}"""
    val signingInput =
      "${ConcordCrypto.base64UrlNoPad(header.toByteArray(Charsets.US_ASCII))}.${ConcordCrypto.base64UrlNoPad(claims.toByteArray(Charsets.US_ASCII))}"
    val sig = sign(signingInput.toByteArray(Charsets.US_ASCII))
    if (sig.size != 64) fail(Failure.ECFAILURE)
    val proof = "$signingInput.${ConcordCrypto.base64UrlNoPad(sig)}"
    if (proof.length > MAX_PROOF_LENGTH) fail(Failure.ECFAILURE)
    return proof
  }
}

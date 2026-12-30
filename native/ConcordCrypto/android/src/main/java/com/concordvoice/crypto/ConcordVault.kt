package com.concordvoice.crypto

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.UUID
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

private const val KEYSTORE = "AndroidKeyStore"
private const val AES_GCM = "AES/GCM/NoPadding"

private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

private fun keystoreCall(body: () -> Unit) {
  try {
    body()
  } catch (e: ConcordCryptoException) {
    throw e
  } catch (_: Exception) {
    fail(Failure.KEYCHAINFAILURE)
  }
}

/**
 * Keeps the unlocked identity key (and optionally its paired preferences key) behind a strong
 * biometric, the Android counterpart of ConcordKeychain.swift.
 *
 * Format:
 * - v1 (legacy): raw DER PKCS#8 bytes (always begins with ASN.1 SEQUENCE tag 0x30)
 * - v2 (bundle): 0x02 || rawPreferencesKey[32] || pkcs8Bytes[...]
 */
class ConcordIdentityVault(
  private val dir: File,
  private val strongBox: Boolean,
  private val prompt: (Cipher, String) -> Cipher,
) {
  fun save(privateKey: PrivateKey, account: String, reason: String) =
    saveBundle(privateKey, null, account, reason)

  fun saveBundle(privateKey: PrivateKey, preferencesKey: ByteArray?, account: String, reason: String) {
    if (preferencesKey != null && preferencesKey.size != ConcordCrypto.KEY_LENGTH) fail(Failure.INVALIDINPUT)
    delete(account)
    val name = name(account)
    lateinit var cipher: Cipher
    keystoreCall {
      val key = generate(name)
      if (!inSecureHardware(key)) {
        keyStore().deleteEntry(name)
        fail(Failure.NOSECUREHARDWARE)
      }
      cipher = Cipher.getInstance(AES_GCM).apply { init(Cipher.ENCRYPT_MODE, key) }
    }
    val unlocked = prompt(cipher, reason)
    val pkcs8 = ConcordCrypto.pkcs8(privateKey)
    val payload = encodeBundle(pkcs8, preferencesKey)
    try {
      keystoreCall { write(file(name), unlocked.iv + unlocked.doFinal(payload)) }
    } finally {
      pkcs8.fill(0)
      payload.fill(0)
    }
  }

  /** With allowUI false the read must fail rather than prompt (INTERACTIONNOTALLOWED). */
  fun load(account: String, reason: String, allowUI: Boolean): PrivateKey {
    val (privateKey, prefs) = loadBundle(account, reason, allowUI)
    prefs?.fill(0)
    return privateKey
  }

  fun loadBundle(account: String, reason: String, allowUI: Boolean): Pair<PrivateKey, ByteArray?> {
    val name = name(account)
    val file = file(name)
    if (!file.exists()) fail(Failure.NOTFOUND)
    lateinit var blob: ByteArray
    lateinit var cipher: Cipher
    keystoreCall {
      blob = AtomicFile(file).readFully()
      val key =
        keyStore().getKey(name, null) as? SecretKey
          ?: run {
            AtomicFile(file).delete()
            fail(Failure.NOTFOUND)
          }
      if (blob.size < ConcordCrypto.IV_LENGTH + ConcordCrypto.TAG_LENGTH) fail(Failure.KEYCHAINFAILURE)
      cipher = Cipher.getInstance(AES_GCM)
      try {
        cipher.init(
          Cipher.DECRYPT_MODE, key, GCMParameterSpec(ConcordCrypto.TAG_LENGTH * 8, blob, 0, ConcordCrypto.IV_LENGTH))
      } catch (_: KeyPermanentlyInvalidatedException) {
        delete(account)
        fail(Failure.NOTFOUND)
      }
    }
    val unlocked = if (allowUI) prompt(cipher, reason) else cipher
    val payload =
      try {
        unlocked.doFinal(blob, ConcordCrypto.IV_LENGTH, blob.size - ConcordCrypto.IV_LENGTH)
      } catch (_: AEADBadTagException) {
        delete(account)
        fail(Failure.NOTFOUND)
      } catch (_: Exception) {
        fail(if (allowUI) Failure.AUTHENTICATIONFAILED else Failure.INTERACTIONNOTALLOWED)
      }
    try {
      val (pkcs8, prefs) = decodeBundle(payload)
      try {
        return ConcordCrypto.privateKey(pkcs8) to prefs
      } finally {
        pkcs8.fill(0)
      }
    } finally {
      payload.fill(0)
    }
  }

  fun delete(account: String) {
    val name = name(account)
    keystoreCall {
      AtomicFile(file(name)).delete()
      keyStore().deleteEntry(name)
    }
  }

  private fun file(name: String) = File(dir.apply { mkdirs() }, "$name.bin")

  private fun generate(name: String): SecretKey {
    fun spec(strong: Boolean) =
      KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(true)
        .setInvalidatedByBiometricEnrollment(true)
        .apply {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
          } else {
            @Suppress("DEPRECATION") setUserAuthenticationValidityDurationSeconds(-1)
          }
          if (strong && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) setIsStrongBoxBacked(true)
        }
        .build()
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    return try {
      generator.apply { init(spec(strongBox)) }.generateKey()
    } catch (e: Exception) {
      if (!strongBox || Build.VERSION.SDK_INT < Build.VERSION_CODES.P || e !is StrongBoxUnavailableException) throw e
      generator.apply { init(spec(false)) }.generateKey()
    }
  }

  private fun inSecureHardware(key: SecretKey): Boolean {
    val info = SecretKeyFactory.getInstance(key.algorithm, KEYSTORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      info.securityLevel in
        setOf(
          KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT,
          KeyProperties.SECURITY_LEVEL_STRONGBOX,
          KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE)
    } else {
      @Suppress("DEPRECATION") info.isInsideSecureHardware
    }
  }

  private fun name(account: String): String =
    "com.concordvoice.identity." +
      MessageDigest.getInstance("SHA-256").digest(account.toByteArray(Charsets.UTF_8)).joinToString("") {
        "%02x".format(it)
      }

  companion object {
    const val BUNDLE_VERSION: Byte = 0x02

    fun encodeBundle(pkcs8: ByteArray, preferencesKey: ByteArray?): ByteArray =
      if (preferencesKey == null) pkcs8.copyOf()
      else byteArrayOf(BUNDLE_VERSION) + preferencesKey + pkcs8

    fun decodeBundle(payload: ByteArray): Pair<ByteArray, ByteArray?> {
      if (payload.isEmpty()) fail(Failure.KEYCHAINFAILURE)
      if (payload[0] == BUNDLE_VERSION) {
        if (payload.size <= 1 + ConcordCrypto.KEY_LENGTH) fail(Failure.KEYCHAINFAILURE)
        val prefs = payload.copyOfRange(1, 1 + ConcordCrypto.KEY_LENGTH)
        val pkcs8 = payload.copyOfRange(1 + ConcordCrypto.KEY_LENGTH, payload.size)
        return pkcs8 to prefs
      }
      if (payload[0] == 0x30.toByte()) {
        return payload.copyOf() to null
      }
      fail(Failure.KEYCHAINFAILURE)
    }
  }
}

/**
 * Keeps the signed-in session record so the app resumes after a relaunch, like
 * ConcordSessionKeychain.swift: device-only (noBackupFilesDir) and readable without a prompt.
 */
class ConcordSessionVault(private val file: File) {
  private val alias = "com.concordvoice.session"

  fun save(record: String) = keystoreCall {
    val cipher = Cipher.getInstance(AES_GCM).apply { init(Cipher.ENCRYPT_MODE, key()) }
    write(file, cipher.iv + cipher.doFinal(record.toByteArray(Charsets.UTF_8)))
  }

  fun load(): String? {
    if (!file.exists()) return null
    var record: String? = null
    keystoreCall {
      val blob = AtomicFile(file).readFully()
      val key = keyStore().getKey(alias, null) as? SecretKey ?: fail(Failure.KEYCHAINFAILURE)
      if (blob.size < ConcordCrypto.IV_LENGTH + ConcordCrypto.TAG_LENGTH) fail(Failure.KEYCHAINFAILURE)
      val cipher = Cipher.getInstance(AES_GCM)
      cipher.init(
        Cipher.DECRYPT_MODE, key, GCMParameterSpec(ConcordCrypto.TAG_LENGTH * 8, blob, 0, ConcordCrypto.IV_LENGTH))
      record = String(cipher.doFinal(blob, ConcordCrypto.IV_LENGTH, blob.size - ConcordCrypto.IV_LENGTH), Charsets.UTF_8)
    }
    return record
  }

  fun delete() = keystoreCall { AtomicFile(file).delete() }

  private fun key(): SecretKey =
    keyStore().getKey(alias, null) as? SecretKey
      ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        .apply {
          init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
              .setKeySize(256)
              .build())
        }
        .generateKey()
}

/**
 * What this device knows about servers and accounts (src/e2ee/accountMemory.ts): digests and server
 * ids, no secret. Not encrypted, because a lost Keystore key would make the record unreadable, and
 * the app then refuses every sign-in.
 */
class ConcordAccountMemory(private val file: File) {
  fun save(record: String) = keystoreCall {
    write(file, record.toByteArray(Charsets.UTF_8))
    // AtomicFile only logs a rename that failed.
    if (String(AtomicFile(file).readFully(), Charsets.UTF_8) != record) {
      throw IOException("The record was not stored")
    }
  }

  /** Null only when nothing was ever stored; any other failure throws. */
  fun load(): String? {
    var record: String? = null
    keystoreCall {
      record =
        try {
          String(AtomicFile(file).readFully(), Charsets.UTF_8)
        } catch (e: FileNotFoundException) {
          if (file.exists()) throw e
          null
        }
    }
    return record
  }
}

/**
 * ADR-0050: Hardware-backed P-256 ECDSA session-binding keys (signing-only, never ECDH or
 * encryption). StrongBox-preferred with TEE floor; software-backed keys are rejected and deleted
 * with NOSECUREHARDWARE.
 */
class ConcordSessionBindingVault(private val strongBox: Boolean) {
  private val prefix = "com.concordvoice.dpop."

  fun createKey(): Pair<String, String> {
    val keyId = UUID.randomUUID().toString().uppercase()
    val alias = "$prefix$keyId"
    lateinit var rawPub64: ByteArray
    keystoreCall {
      fun spec(strong: Boolean) =
        KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
          .setUserAuthenticationRequired(false)
          .apply {
            if (strong && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) setIsStrongBoxBacked(true)
          }
          .build()
      val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
      val kp =
        try {
          kpg.apply { initialize(spec(strongBox)) }.generateKeyPair()
        } catch (e: Exception) {
          if (!strongBox || Build.VERSION.SDK_INT < Build.VERSION_CODES.P || e !is StrongBoxUnavailableException) {
            throw e
          }
          kpg.apply { initialize(spec(false)) }.generateKeyPair()
        }
      if (!inSecureHardware(kp.private)) {
        keyStore().deleteEntry(alias)
        fail(Failure.NOSECUREHARDWARE)
      }
      val pub = kp.public as ECPublicKey
      rawPub64 = ConcordDPoP.padTo32(pub.w.affineX.toByteArray()) + ConcordDPoP.padTo32(pub.w.affineY.toByteArray())
    }
    val (_, _, jkt) = ConcordDPoP.jwkThumbprint(rawPub64)
    return keyId to jkt
  }

  fun signProof(
    keyId: String,
    method: String,
    url: String,
    refreshToken: String?,
    iatSeconds: Long?,
  ): String {
    if (!UUID_RE.matches(keyId)) fail(Failure.INVALIDINPUT)
    val alias = "$prefix$keyId"
    val ks = keyStore()
    val entry = ks.getEntry(alias, null) as? KeyStore.PrivateKeyEntry ?: fail(Failure.NOTFOUND)
    if (!inSecureHardware(entry.privateKey)) fail(Failure.NOSECUREHARDWARE)
    val pub = entry.certificate.publicKey as ECPublicKey
    val rawPub64 = ConcordDPoP.padTo32(pub.w.affineX.toByteArray()) + ConcordDPoP.padTo32(pub.w.affineY.toByteArray())
    val iat = iatSeconds ?: (System.currentTimeMillis() / 1000L)
    val jti = UUID.randomUUID().toString().lowercase()
    return ConcordDPoP.formatProof(rawPub64, method, url, refreshToken, iat, jti) { input ->
      val der =
        Signature.getInstance("SHA256withECDSA").run {
          initSign(entry.privateKey)
          update(input)
          sign()
        }
      ConcordDPoP.derToP1363(der)
    }
  }

  fun deleteKey(keyId: String) {
    if (!UUID_RE.matches(keyId)) fail(Failure.INVALIDINPUT)
    keystoreCall { keyStore().deleteEntry("$prefix$keyId") }
  }

  fun deleteAllKeys() = keystoreCall {
    val ks = keyStore()
    val aliases = ks.aliases().toList().filter { it.startsWith(prefix) }
    aliases.forEach(ks::deleteEntry)
  }

  private fun inSecureHardware(key: PrivateKey): Boolean {
    val info = KeyFactory.getInstance(key.algorithm, KEYSTORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      info.securityLevel in
        setOf(
          KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT,
          KeyProperties.SECURITY_LEVEL_STRONGBOX,
          KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE)
    } else {
      @Suppress("DEPRECATION") info.isInsideSecureHardware
    }
  }

  private companion object {
    val UUID_RE = Regex("^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$")
  }
}

private fun write(file: File, bytes: ByteArray) {
  file.parentFile?.mkdirs()
  val atomic = AtomicFile(file)
  val out = atomic.startWrite()
  try {
    out.write(bytes)
    atomic.finishWrite(out)
  } catch (e: Exception) {
    atomic.failWrite(out)
    throw e
  }
}

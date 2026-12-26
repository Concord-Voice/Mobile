package com.concordvoice.crypto

import java.security.PrivateKey
import java.util.Base64
import java.util.UUID

/**
 * Purpose-separated in-memory key handles. JavaScript only ever holds an opaque uppercase UUID
 * handle string; key bytes stay native. Wrong-kind and unknown handles fail closed.
 */
class ConcordKeyStore {
  sealed interface Entry {
    class ChannelKey(val key: ByteArray) : Entry

    class PreferencesKey(val key: ByteArray) : Entry

    class RsaPrivate(val key: PrivateKey) : Entry

    class P384Private(val key: PrivateKey) : Entry

    class TdrSessionKey(val key: ByteArray) : Entry

    class SplitWrapKey(val key: ByteArray) : Entry

    class UpgradeSecret(val key: ByteArray) : Entry

    class AuthorityDkx(val key: PrivateKey, val publicPoint97: ByteArray) : Entry

    class AuthorityRoot(val key: PrivateKey, val publicPoint97: ByteArray) : Entry
  }

  private val entries = HashMap<String, Entry>()

  // Uppercase, like Swift's UUID().uuidString: the JS HANDLE pattern accepts only [0-9A-F].
  @Synchronized
  fun add(entry: Entry): String = UUID.randomUUID().toString().uppercase().also { entries[it] = entry }

  fun channelKey(handle: String): ByteArray =
    (entry(handle) as? Entry.ChannelKey)?.key ?: fail(Failure.WRONGKEYKIND)

  /** A copy taken under the lock, so a release cannot zero it halfway. */
  @Synchronized fun channelKeyCopy(handle: String): ByteArray = channelKey(handle).copyOf()

  fun preferencesKey(handle: String): ByteArray =
    (entry(handle) as? Entry.PreferencesKey)?.key ?: fail(Failure.WRONGKEYKIND)

  @Synchronized fun preferencesKeyCopy(handle: String): ByteArray = preferencesKey(handle).copyOf()

  fun rsaPrivate(handle: String): PrivateKey =
    (entry(handle) as? Entry.RsaPrivate)?.key ?: fail(Failure.WRONGKEYKIND)

  fun p384Private(handle: String): PrivateKey =
    (entry(handle) as? Entry.P384Private)?.key ?: fail(Failure.WRONGKEYKIND)

  @Synchronized
  fun takeTdrSessionKey(handle: String): ByteArray {
    val e = entries[handle] ?: fail(Failure.UNKNOWNHANDLE)
    if (e !is Entry.TdrSessionKey) fail(Failure.WRONGKEYKIND)
    entries.remove(handle)
    return e.key
  }

  fun splitWrapKey(handle: String): ByteArray =
    (entry(handle) as? Entry.SplitWrapKey)?.key ?: fail(Failure.WRONGKEYKIND)

  @Synchronized
  fun takeUpgradeSecret(handle: String): ByteArray {
    val e = entries[handle] ?: fail(Failure.UNKNOWNHANDLE)
    if (e !is Entry.UpgradeSecret) fail(Failure.WRONGKEYKIND)
    entries.remove(handle)
    return e.key
  }

  fun authorityDkx(handle: String): Pair<PrivateKey, ByteArray> {
    val e = entry(handle) as? Entry.AuthorityDkx ?: fail(Failure.WRONGKEYKIND)
    return e.key to e.publicPoint97.copyOf()
  }

  fun authorityRoot(handle: String): Pair<PrivateKey, ByteArray> {
    val e = entry(handle) as? Entry.AuthorityRoot ?: fail(Failure.WRONGKEYKIND)
    return e.key to e.publicPoint97.copyOf()
  }

  @Synchronized
  fun release(handle: String) {
    wipe(entries.remove(handle))
  }

  @Synchronized
  fun releaseAll() {
    entries.values.forEach(::wipe)
    entries.clear()
  }

  private fun wipe(entry: Entry?) {
    when (entry) {
      is Entry.ChannelKey -> entry.key.fill(0)
      is Entry.PreferencesKey -> entry.key.fill(0)
      is Entry.TdrSessionKey -> entry.key.fill(0)
      is Entry.SplitWrapKey -> entry.key.fill(0)
      is Entry.UpgradeSecret -> entry.key.fill(0)
      else -> Unit
    }
  }

  val count: Int
    @Synchronized get() = entries.size

  @Synchronized private fun entry(handle: String): Entry = entries[handle] ?: fail(Failure.UNKNOWNHANDLE)
}

/**
 * The operations JavaScript can call, in base64 and handles. Shared by the React Native module and
 * the tests, so the tests exercise the same surface the app uses. [derive] and [deriveRaw] are
 * Argon2id; JVM unit tests swap them because the JNI library only exists in an Android build.
 */
class ConcordCryptoService(
  val store: ConcordKeyStore = ConcordKeyStore(),
  private val derive: (String, ByteArray) -> ByteArray = ConcordCrypto::deriveArgon2id,
  private val deriveRaw: (ByteArray, ByteArray) -> ByteArray = ConcordCrypto::deriveArgon2idRaw,
) {
  // MARK: Identity (backward-compatible + preferences bundle)

  fun unlockIdentity(password: String, saltBase64: String, wrappedPrivateKeyBase64: String): String {
    ConcordCrypto.validateUnicodeScalars(password)
    val wrappingKey = derive(password, decode(saltBase64))
    try {
      val privateKey = ConcordCrypto.unwrapPrivateKey(decode(wrappedPrivateKeyBase64), wrappingKey)
      return store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey))
    } finally {
      wrappingKey.fill(0)
    }
  }

  fun unlockIdentityWithPreferences(
    password: String,
    saltBase64: String,
    wrappedPrivateKeyBase64: String,
    keyDerivationAlg: String,
  ): Map<String, String> {
    ConcordCrypto.validateUnicodeScalars(password)
    val salt = decode(saltBase64)
    val wrapped = decode(wrappedPrivateKeyBase64)
    val wrappingKey =
      when (keyDerivationAlg) {
        "argon2id" -> derive(password, salt)
        "pbkdf2" -> ConcordCrypto.derivePBKDF2(password, salt)
        else -> fail(Failure.INVALIDINPUT)
      }
    val privateKey =
      try {
        ConcordCrypto.unwrapPrivateKey(wrapped, wrappingKey)
      } finally {
        wrappingKey.fill(0)
      }
    val spki = ConcordCrypto.spki(privateKey)
    val prefsSalt = salt + ConcordCrypto.PREFERENCES_DOMAIN_SEPARATOR
    val prefsKey =
      try {
        when (keyDerivationAlg) {
          "argon2id" -> derive(password, prefsSalt)
          "pbkdf2" -> ConcordCrypto.derivePBKDF2(password, prefsSalt)
          else -> fail(Failure.INVALIDINPUT)
        }
      } finally {
        prefsSalt.fill(0)
      }
    return mapOf(
      "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey)),
      "preferencesKeyHandle" to store.add(ConcordKeyStore.Entry.PreferencesKey(prefsKey)),
      "publicKeySpkiBase64" to encode(spki),
    )
  }

  fun createIdentity(password: String): Map<String, String> {
    ConcordCrypto.validateUnicodeScalars(password)
    val salt = ConcordCrypto.randomBytes(16)
    val wrappingKey = derive(password, salt)
    try {
      val pair = ConcordCrypto.generateRSAKeyPair()
      val spki = ConcordCrypto.spki(pair.public)
      val wrapped = ConcordCrypto.wrapPrivateKey(pair.private, wrappingKey)
      return mapOf(
        "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(pair.private)),
        "publicKeySpkiBase64" to encode(spki),
        "wrappedPrivateKeyBase64" to encode(wrapped),
        "keyDerivationSalt" to encode(salt),
        "keyDerivationAlg" to "argon2id",
      )
    } finally {
      wrappingKey.fill(0)
    }
  }

  fun createIdentityWithPreferences(password: String): Map<String, String> {
    ConcordCrypto.validateUnicodeScalars(password)
    val salt = ConcordCrypto.randomBytes(16)
    val prefsSalt = salt + ConcordCrypto.PREFERENCES_DOMAIN_SEPARATOR
    val wrappingKey = derive(password, salt)
    val prefsKey =
      try {
        derive(password, prefsSalt)
      } finally {
        prefsSalt.fill(0)
      }
    try {
      val pair = ConcordCrypto.generateRSAKeyPair()
      val spki = ConcordCrypto.spki(pair.public)
      val wrapped = ConcordCrypto.wrapPrivateKey(pair.private, wrappingKey)
      return mapOf(
        "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(pair.private)),
        "preferencesKeyHandle" to store.add(ConcordKeyStore.Entry.PreferencesKey(prefsKey)),
        "publicKeySpkiBase64" to encode(spki),
        "wrappedPrivateKeyBase64" to encode(wrapped),
        "keyDerivationSalt" to encode(salt),
        "keyDerivationAlg" to "argon2id",
      )
    } finally {
      wrappingKey.fill(0)
    }
  }

  fun rewrapIdentityWithPassword(privateKeyHandle: String, newPassword: String): Map<String, String> {
    ConcordCrypto.validateUnicodeScalars(newPassword)
    val privateKey = store.rsaPrivate(privateKeyHandle)
    val salt = ConcordCrypto.randomBytes(16)
    val prefsSalt = salt + ConcordCrypto.PREFERENCES_DOMAIN_SEPARATOR
    val wrappingKey = derive(newPassword, salt)
    val prefsKey =
      try {
        derive(newPassword, prefsSalt)
      } finally {
        prefsSalt.fill(0)
      }
    try {
      val spki = ConcordCrypto.spki(privateKey)
      val wrapped = ConcordCrypto.wrapPrivateKey(privateKey, wrappingKey)
      return mapOf(
        "publicKeySpkiBase64" to encode(spki),
        "wrappedPrivateKeyBase64" to encode(wrapped),
        "keyDerivationSalt" to encode(salt),
        "keyDerivationAlg" to "argon2id",
        "preferencesKeyHandle" to store.add(ConcordKeyStore.Entry.PreferencesKey(prefsKey)),
      )
    } finally {
      wrappingKey.fill(0)
    }
  }

  fun publicKeySpki(privateKeyHandle: String): String =
    encode(ConcordCrypto.spki(store.rsaPrivate(privateKeyHandle)))

  // MARK: Channel Keys, Messages & Blobs

  fun generateChannelKey(): String =
    store.add(ConcordKeyStore.Entry.ChannelKey(ConcordCrypto.randomBytes(ConcordCrypto.KEY_LENGTH)))

  fun unwrapChannelKey(wrappedKeyBase64: String, privateKeyHandle: String): String {
    val key = ConcordCrypto.unwrapChannelKey(decode(wrappedKeyBase64), store.rsaPrivate(privateKeyHandle))
    return store.add(ConcordKeyStore.Entry.ChannelKey(key))
  }

  fun wrapChannelKey(channelKeyHandle: String, publicKeySpkiBase64: String): String {
    val publicKey = ConcordCrypto.publicKey(decode(publicKeySpkiBase64))
    return encode(ConcordCrypto.wrapChannelKey(store.channelKey(channelKeyHandle), publicKey))
  }

  fun encryptMessage(plaintext: String, channelKeyHandle: String): String =
    encode(ConcordCrypto.encryptMessage(plaintext, store.channelKey(channelKeyHandle)))

  fun decryptMessage(ciphertextBase64: String, channelKeyHandle: String): String =
    ConcordCrypto.decryptMessage(decode(ciphertextBase64), store.channelKey(channelKeyHandle))

  fun encryptBlob(plaintextJson: String, preferencesKeyHandle: String): String =
    encode(ConcordCrypto.encryptBlob(plaintextJson, store.preferencesKey(preferencesKeyHandle)))

  fun decryptBlob(ciphertextBase64: String, preferencesKeyHandle: String): String =
    ConcordCrypto.decryptBlob(decode(ciphertextBase64), store.preferencesKey(preferencesKeyHandle))

  // MARK: ADR-0051 v1 (Dormant readers & credential primitives)

  fun parseCredentialDescriptor(authenticatedRealm: String, descriptorUtf8: String): Map<String, Any> {
    val d = ConcordNonmediaV1.parseCredentialDescriptor(descriptorUtf8.toByteArray(Charsets.UTF_8), authenticatedRealm)
    return mapOf(
      "realm" to d.realm,
      "subjectBase64" to d.subjectBase64,
      "generation" to d.generation.toDouble(),
      "saltBase64" to d.saltBase64,
      "mKib" to d.mKib.toDouble(),
      "t" to d.t.toDouble(),
      "p" to d.p.toDouble(),
    )
  }

  fun channelKeyCapsuleLabel(fields: List<Any>): String =
    encode(ConcordNonmediaV1.encodeContext("channel-key-capsule-v1", fields))

  fun deriveSplitCredential(
    password: String,
    descriptorUtf8: String,
    authenticatedRealm: String,
  ): Map<String, String> {
    ConcordCrypto.validateUnicodeScalars(password)
    val descriptor =
      ConcordNonmediaV1.parseCredentialDescriptor(descriptorUtf8.toByteArray(Charsets.UTF_8), authenticatedRealm)
    val derived = ConcordNonmediaV1.deriveSplitCredential(password, descriptor, derive)
    return mapOf(
      "authProofBase64Url" to derived.authProofBase64Url,
      "wrapKeyHandle" to store.add(ConcordKeyStore.Entry.SplitWrapKey(derived.wrapKey)),
      "preferencesKeyHandle" to store.add(ConcordKeyStore.Entry.PreferencesKey(derived.preferencesKey)),
    )
  }

  fun computeLegacyLoginProof(
    password: String,
    mKib: Long,
    t: Long,
    p: Long,
    legacySaltBase64: String,
    realm: String,
    subjectBase64: String,
    emailUtf8: String,
    nonceBase64: String,
  ): String {
    ConcordCrypto.validateUnicodeScalars(password)
    return encode(
      ConcordNonmediaV1.computeLegacyLoginProof(
        password,
        mKib,
        t,
        p,
        ConcordCrypto.decodeCanonicalBase64(legacySaltBase64, 16),
        realm,
        ConcordCrypto.decodeCanonicalBase64(subjectBase64, 32),
        emailUtf8.toByteArray(Charsets.UTF_8),
        ConcordCrypto.decodeCanonicalBase64(nonceBase64, 32),
        derive,
      ))
  }

  fun openUpgradeChallenge(
    challengeCiphertextBase64: String,
    ticketBase64: String,
    privateKeyHandle: String,
  ): String {
    val secret =
      ConcordNonmediaV1.openUpgradeChallenge(
        ConcordCrypto.decodeCanonicalBase64(challengeCiphertextBase64),
        ConcordCrypto.decodeCanonicalBase64(ticketBase64, 32),
        store.rsaPrivate(privateKeyHandle),
      )
    return store.add(ConcordKeyStore.Entry.UpgradeSecret(secret))
  }

  fun computeUpgradeProof(
    upgradeSecretHandle: String,
    ticketBase64: String,
    submissionFieldsUtf8: List<String>,
  ): String {
    val secret = store.takeUpgradeSecret(upgradeSecretHandle)
    try {
      return encode(
        ConcordNonmediaV1.computeUpgradeProof(
          secret,
          ConcordCrypto.decodeCanonicalBase64(ticketBase64, 32),
          submissionFieldsUtf8.map { it.toByteArray(Charsets.UTF_8) },
        ))
    } finally {
      secret.fill(0)
    }
  }

  fun rewrapIdentityWithSplitWrapKey(privateKeyHandle: String, wrapKeyHandle: String): String =
    encode(ConcordCrypto.wrapPrivateKey(store.rsaPrivate(privateKeyHandle), store.splitWrapKey(wrapKeyHandle)))

  fun decryptMessageV1(envelope: String, channelKeyHandle: String, fields: List<Any>): String =
    ConcordCrypto.decodeStrictUtf8(
      ConcordNonmediaV1.openTextEnvelope("m1", envelope, store.channelKey(channelKeyHandle), "message-v1", fields))

  fun decryptBlobV1(envelope: String, preferencesKeyHandle: String, fields: List<Any>): String =
    ConcordCrypto.decodeStrictUtf8(
      ConcordNonmediaV1.openTextEnvelope("b1", envelope, store.preferencesKey(preferencesKeyHandle), "blob-v1", fields))

  fun unwrapIdentityV1(envelope: String, wrapKeyHandle: String, fields: List<Any>): Map<String, String> {
    val pkcs8 =
      ConcordNonmediaV1.openTextEnvelope(
        "ek1", envelope, store.splitWrapKey(wrapKeyHandle), "account-ek-wrap-v1", fields)
    try {
      val privateKey = ConcordCrypto.privateKey(pkcs8)
      val spki = ConcordCrypto.spki(privateKey)
      return mapOf(
        "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey)),
        "publicKeySpkiBase64" to encode(spki),
      )
    } finally {
      pkcs8.fill(0)
    }
  }

  fun unwrapRecoveryKeysV1(
    privateEnvelope: String,
    privateFields: List<Any>,
    prefsEnvelope: String?,
    prefsFields: List<Any>?,
    privateSaltBase64: String,
    prefsSaltBase64: String?,
    recoveryKeyBase58: String,
  ): Map<String, Any?> {
    val hasAllPrefs = prefsEnvelope != null && prefsFields != null && prefsSaltBase64 != null
    val hasAnyPrefs = prefsEnvelope != null || prefsFields != null || prefsSaltBase64 != null
    if (hasAnyPrefs && !hasAllPrefs) fail(Failure.INVALIDINPUT)
    val recoveryBytes = ConcordRecovery.parseRecoveryKey(recoveryKeyBase58)
    try {
      val privSalt = ConcordCrypto.decodeCanonicalBase64(privateSaltBase64, 16)
      val privWrapKey = deriveRaw(recoveryBytes, privSalt)
      val pkcs8 =
        try {
          ConcordNonmediaV1.openTextEnvelope("rw1-private", privateEnvelope, privWrapKey, "recovery-wrap-v1", privateFields)
        } finally {
          privWrapKey.fill(0)
        }
      val privateKey =
        try {
          ConcordCrypto.privateKey(pkcs8)
        } finally {
          pkcs8.fill(0)
        }
      val spki = ConcordCrypto.spki(privateKey)
      var prefsHandle: String? = null
      if (prefsEnvelope != null && prefsFields != null && prefsSaltBase64 != null) {
        val prefsSalt = ConcordCrypto.decodeCanonicalBase64(prefsSaltBase64, 16)
        val prefsWrapKey = deriveRaw(recoveryBytes, prefsSalt)
        val rawPrefs =
          try {
            ConcordNonmediaV1.openTextEnvelope(
              "rw1-preferences", prefsEnvelope, prefsWrapKey, "recovery-prefs-wrap-v1", prefsFields)
          } finally {
            prefsWrapKey.fill(0)
          }
        if (rawPrefs.size != ConcordCrypto.KEY_LENGTH) {
          rawPrefs.fill(0)
          fail(Failure.INVALIDINPUT)
        }
        prefsHandle = store.add(ConcordKeyStore.Entry.PreferencesKey(rawPrefs))
      }
      return mapOf(
        "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey)),
        "preferencesKeyHandle" to prefsHandle,
        "publicKeySpkiBase64" to encode(spki),
      )
    } finally {
      recoveryBytes.fill(0)
    }
  }

  // MARK: Recovery Key & TDR v2

  fun generateRecoveryKey(): String = ConcordRecovery.generateRecoveryKey()

  fun wrapKeysWithRecoveryKey(
    privateKeyHandle: String,
    preferencesKeyHandle: String?,
    recoveryKeyBase58: String,
  ): Map<String, Any?> {
    val privateKey = store.rsaPrivate(privateKeyHandle)
    val prefsKey = preferencesKeyHandle?.let { store.preferencesKey(it) }
    val wrapped = ConcordRecovery.wrapKeysWithRecoveryKey(privateKey, prefsKey, recoveryKeyBase58, deriveRaw)
    return mapOf(
      "wrappedPrivateKeyBase64" to encode(wrapped.wrappedPrivateKey),
      "privateKeySaltBase64" to encode(wrapped.privateKeySalt),
      "wrappedPreferencesKeyBase64" to wrapped.wrappedPreferencesKey?.let(::encode),
      "preferencesKeySaltBase64" to wrapped.preferencesKeySalt?.let(::encode),
    )
  }

  fun unwrapKeysWithRecoveryKey(
    wrappedPrivateKeyBase64: String,
    privateKeySaltBase64: String,
    wrappedPreferencesKeyBase64: String?,
    preferencesKeySaltBase64: String?,
    recoveryKeyBase58: String,
  ): Map<String, Any?> {
    val (privateKey, prefsKey, spki) =
      ConcordRecovery.unwrapKeysWithRecoveryKey(
        decode(wrappedPrivateKeyBase64),
        decode(privateKeySaltBase64),
        wrappedPreferencesKeyBase64?.let(::decode),
        preferencesKeySaltBase64?.let(::decode),
        recoveryKeyBase58,
        deriveRaw,
      )
    return mapOf(
      "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey)),
      "preferencesKeyHandle" to prefsKey?.let { store.add(ConcordKeyStore.Entry.PreferencesKey(it)) },
      "publicKeySpkiBase64" to encode(spki),
    )
  }

  fun sha256Base64(utf8Text: String): String =
    encode(ConcordCrypto.sha256(utf8Text.toByteArray(Charsets.UTF_8)))

  fun generateDeviceRecoveryKeyPair(): Map<String, String> {
    val (privateKey, pub, nonce) = ConcordRecovery.generateP384KeyPair()
    return mapOf(
      "privateKeyHandle" to store.add(ConcordKeyStore.Entry.P384Private(privateKey)),
      "publicKeyBase64" to encode(pub),
      "nonceBase64" to encode(nonce),
    )
  }

  fun deriveDeviceRecoverySession(
    privateKeyHandle: String,
    peerPublicKeyBase64: String,
    canonicalTranscriptUtf8: String,
  ): Map<String, String> {
    val session =
      ConcordRecovery.deriveTdrSession(
        store.p384Private(privateKeyHandle),
        ConcordCrypto.decodeCanonicalBase64(peerPublicKeyBase64, 97),
        canonicalTranscriptUtf8.toByteArray(Charsets.UTF_8),
      )
    return mapOf(
      "sessionKeyHandle" to store.add(ConcordKeyStore.Entry.TdrSessionKey(session.encryptionKey)),
      "transcriptHashBase64" to encode(session.transcriptHash),
      "fingerprint" to session.fingerprint,
    )
  }

  fun encryptDeviceRecoveryApproval(
    sessionKeyHandle: String,
    privateKeyHandle: String,
    transcriptHashBase64: String,
  ): String {
    val sessionKey = store.takeTdrSessionKey(sessionKeyHandle)
    val pkcs8 = ConcordCrypto.pkcs8(store.rsaPrivate(privateKeyHandle))
    try {
      return encode(
        ConcordRecovery.encryptTdrApproval(
          pkcs8, sessionKey, ConcordCrypto.decodeCanonicalBase64(transcriptHashBase64, 32)))
    } finally {
      sessionKey.fill(0)
      pkcs8.fill(0)
    }
  }

  fun decryptDeviceRecoveryApproval(
    sessionKeyHandle: String,
    payloadBase64: String,
    transcriptHashBase64: String,
  ): Map<String, String> {
    if (payloadBase64.length > ConcordRecovery.TDR_MAX_PAYLOAD_CHARS) fail(Failure.INVALIDINPUT)
    val sessionKey = store.takeTdrSessionKey(sessionKeyHandle)
    try {
      val pkcs8 =
        ConcordRecovery.decryptTdrApproval(
          ConcordCrypto.decodeCanonicalBase64(payloadBase64),
          sessionKey,
          ConcordCrypto.decodeCanonicalBase64(transcriptHashBase64, 32),
        )
      try {
        val privateKey = ConcordCrypto.privateKey(pkcs8)
        val spki = ConcordCrypto.spki(privateKey)
        return mapOf(
          "privateKeyHandle" to store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey)),
          "publicKeySpkiBase64" to encode(spki),
        )
      } finally {
        pkcs8.fill(0)
      }
    } finally {
      sessionKey.fill(0)
    }
  }

  fun sha384Base64(dataBase64: String): String =
    encode(ConcordAuthorityCrypto.sha384(ConcordAuthorityCrypto.decodeCanonicalBase64(dataBase64, allowEmpty = true)))

  fun sha512Base64(dataBase64: String): String =
    encode(ConcordAuthorityCrypto.sha512(ConcordAuthorityCrypto.decodeCanonicalBase64(dataBase64, allowEmpty = true)))

  fun validateRsa4096EkSpki(spkiBase64: String): Boolean =
    ConcordAuthorityCrypto.validateRsa4096EkSpki(ConcordAuthorityCrypto.decodeCanonicalBase64(spkiBase64))

  fun p384TlsPin(pointBase64: String): String =
    encode(ConcordAuthorityCrypto.p384TlsPin(ConcordAuthorityCrypto.decodeCanonicalBase64(pointBase64)))

  fun verifyP384Signature(pointBase64: String, messageBase64: String, signatureBase64: String): Boolean =
    ConcordAuthorityCrypto.verifyP384Signature(
      ConcordAuthorityCrypto.decodeCanonicalBase64(pointBase64),
      ConcordAuthorityCrypto.decodeCanonicalBase64(messageBase64, allowEmpty = true),
      ConcordAuthorityCrypto.decodeCanonicalBase64(signatureBase64),
    )

  fun verifyRsaPssSha256(spkiBase64: String, messageBase64: String, signatureBase64: String): Boolean =
    ConcordAuthorityCrypto.verifyRsaPssSha256(
      ConcordAuthorityCrypto.decodeCanonicalBase64(spkiBase64),
      ConcordAuthorityCrypto.decodeCanonicalBase64(messageBase64, allowEmpty = true),
      ConcordAuthorityCrypto.decodeCanonicalBase64(signatureBase64),
    )

  fun generateAuthorityDkxKeyPair(): Map<String, String> {
    val (priv, pub97) = ConcordAuthorityCrypto.generateP384DkxKeyPair()
    return mapOf(
      "privateKeyHandle" to store.add(ConcordKeyStore.Entry.AuthorityDkx(priv, pub97)),
      "publicKeyBase64" to encode(pub97),
    )
  }

  fun openDeviceWrap(
    dkxPrivateKeyHandle: String,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    deviceEntryDigestBase64: String,
    epkBase64: String,
    nonceBase64: String,
    ciphertextBase64: String,
    expectRoot: Boolean,
    expectedRootPointBase64: String?,
    expectedEkSpkiBase64: String,
  ): Map<String, String?> {
    val (dkxPriv, dkxPub) = store.authorityDkx(dkxPrivateKeyHandle)
    val digest = ConcordAuthorityCrypto.decodeCanonicalBase64(deviceEntryDigestBase64)
    val epk = ConcordAuthorityCrypto.decodeCanonicalBase64(epkBase64)
    val nonce = ConcordAuthorityCrypto.decodeCanonicalBase64(nonceBase64)
    val ct = ConcordAuthorityCrypto.decodeCanonicalBase64(ciphertextBase64)
    val expectedRoot =
      if (expectedRootPointBase64.isNullOrEmpty()) null
      else ConcordAuthorityCrypto.decodeCanonicalBase64(expectedRootPointBase64)
    val expectedEk = ConcordAuthorityCrypto.decodeCanonicalBase64(expectedEkSpkiBase64)
    val (ekPriv, rootPair) =
      ConcordAuthorityCrypto.openWrapAndVerify(
        dkxPriv, dkxPub, realmId, accountId, recipientDeviceId, digest, epk, nonce, ct,
        expectRoot, expectedRoot, expectedEk,
      )
    val ekHandle = store.add(ConcordKeyStore.Entry.RsaPrivate(ekPriv))
    val rootHandle =
      rootPair?.let { (rk, rp) -> store.add(ConcordKeyStore.Entry.AuthorityRoot(rk, rp)) }
    return mapOf("ekPrivateKeyHandle" to ekHandle, "rootPrivateKeyHandle" to rootHandle)
  }

  fun sealDeviceWrap(
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    recipientDkxBase64: String,
    deviceEntryDigestBase64: String,
    ekPrivateKeyHandle: String,
    rootPrivateKeyHandle: String?,
  ): Map<String, String> {
    val recipientDkx = ConcordAuthorityCrypto.decodeCanonicalBase64(recipientDkxBase64)
    val digest = ConcordAuthorityCrypto.decodeCanonicalBase64(deviceEntryDigestBase64)
    val ekPriv = store.rsaPrivate(ekPrivateKeyHandle)
    val ekPkcs8 = ConcordCrypto.pkcs8(ekPriv)
    var rootPkcs8 = ByteArray(0)
    try {
      if (!rootPrivateKeyHandle.isNullOrEmpty()) {
        val (rk, rp) = store.authorityRoot(rootPrivateKeyHandle)
        val ecRoot = rk as? java.security.interfaces.ECPrivateKey ?: fail(Failure.WRONGKEYKIND)
        rootPkcs8 = ConcordAuthorityCrypto.encodeCanonicalP384Pkcs8(ecRoot, rp)
      }
      val (ephPriv, ephPub) = ConcordAuthorityCrypto.generateP384DkxKeyPair()
      val nonce = ByteArray(ConcordAuthorityCrypto.WRAP_NONCE_LENGTH).also { java.security.SecureRandom().nextBytes(it) }
      val (epk, outNonce, ct) =
        ConcordAuthorityCrypto.sealWrapDeterministic(
          ephPriv, ephPub, nonce, realmId, accountId, recipientDeviceId,
          recipientDkx, digest, rootPkcs8, ekPkcs8,
        )
      return mapOf(
        "epkBase64" to encode(epk),
        "nonceBase64" to encode(outNonce),
        "ciphertextBase64" to encode(ct),
      )
    } finally {
      ekPkcs8.fill(0)
      rootPkcs8.fill(0)
    }
  }

  private fun encode(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

  private fun decode(base64: String): ByteArray =
    try {
      Base64.getDecoder().decode(base64)
    } catch (_: IllegalArgumentException) {
      fail(Failure.INVALIDINPUT)
    }
}

package com.concordvoice.crypto

import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECParameterSpec
import java.security.AlgorithmParameters
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConcordCryptoParityTest {
  private fun fakeArgon2(secret: ByteArray, salt: ByteArray): ByteArray =
    ConcordCrypto.sha256(secret + salt)

  private fun fakeArgon2Str(password: String, salt: ByteArray): ByteArray =
    fakeArgon2(password.toByteArray(Charsets.UTF_8), salt)

  @Test fun pbkdf2DeterministicAndSeparatesPreferences() {
    val salt = ByteArray(16) { 0x11 }
    val k1 = ConcordCrypto.derivePBKDF2("pässwörd", salt)
    val k2 = ConcordCrypto.derivePBKDF2("pässwörd", salt)
    val prefs = ConcordCrypto.derivePreferencesKeyPBKDF2("pässwörd", salt)
    assertEquals(32, k1.size)
    assertArrayEquals(k1, k2)
    assertTrue(!k1.contentEquals(prefs))
  }

  @Test fun unicodeScalarValidationRejectsLoneSurrogates() {
    assertEquals("hello", ConcordCrypto.validateUnicodeScalars("hello"))
    val loneHigh = String(charArrayOf(0xD800.toChar()))
    val loneLow = String(charArrayOf(0xDC00.toChar()))
    for (bad in listOf(loneHigh, loneLow)) {
      val err = runCatching { ConcordCrypto.validateUnicodeScalars(bad) }.exceptionOrNull() as? ConcordCryptoException
      assertEquals(Failure.INVALIDUNICODE, err?.failure)
    }
  }

  /** A legacy account as a sign-in opens it: the key and the preferences key. */
  private fun legacyIdentity(service: ConcordCryptoService, password: String): Map<String, String> {
    val created = service.createIdentity(password)
    val opened =
      service.unlockIdentityWithPreferences(
        password,
        created.getValue("keyDerivationSalt"),
        created.getValue("wrappedPrivateKeyBase64"),
        "argon2id",
      )
    assertEquals(created["publicKeySpkiBase64"], opened["publicKeySpkiBase64"])
    return opened
  }

  @Test fun keyStoreEnforcesSevenPurposeSeparatedKinds() {
    val service = ConcordCryptoService(derive = ::fakeArgon2Str, deriveRaw = ::fakeArgon2)
    val channel = service.generateChannelKey()
    val created = legacyIdentity(service, "pw-12345678")
    val priv = created.getValue("privateKeyHandle")
    val prefs = created.getValue("preferencesKeyHandle")
    val spki = created.getValue("publicKeySpkiBase64")
    val tdrPriv = service.generateDeviceRecoveryKeyPair().getValue("privateKeyHandle")

    fun expectFailure(expected: Failure, block: () -> Any?) {
      val err = runCatching(block).exceptionOrNull() as? ConcordCryptoException
      assertEquals(expected, err?.failure)
    }
    expectFailure(Failure.WRONGKEYKIND) { service.wrapChannelKey(prefs, spki) }
    expectFailure(Failure.WRONGKEYKIND) { service.encryptMessage("hi", prefs) }
    expectFailure(Failure.WRONGKEYKIND) { service.encryptBlob("{}", channel) }
    expectFailure(Failure.WRONGKEYKIND) { service.encryptMessage("hi", tdrPriv) }
    expectFailure(Failure.UNKNOWNHANDLE) { service.publicKeySpki("${priv}X") }
    service.store.releaseAll()
  }

  @Test fun biometricBundleEncodesV2AndReadsLegacyV1() {
    val pkcs8 = byteArrayOf(0x30, 0x05, 0x01, 0x02, 0x03, 0x04, 0x05)
    val prefs = ByteArray(32) { it.toByte() }
    val v2 = ConcordIdentityVault.encodeBundle(pkcs8, prefs)
    assertEquals(0x02.toByte(), v2[0])
    val (decodedPkcs8, decodedPrefs) = ConcordIdentityVault.decodeBundle(v2)
    assertArrayEquals(pkcs8, decodedPkcs8)
    assertArrayEquals(prefs, decodedPrefs)

    val (v1Pkcs8, v1Prefs) = ConcordIdentityVault.decodeBundle(pkcs8)
    assertArrayEquals(pkcs8, v1Pkcs8)
    assertNull(v1Prefs)
  }

  @Test fun recoveryKeyRoundTripWithTwoSalts() {
    val service = ConcordCryptoService(derive = ::fakeArgon2Str, deriveRaw = ::fakeArgon2)
    val created = legacyIdentity(service, "old-password")
    val priv = created.getValue("privateKeyHandle")
    val prefs = created.getValue("preferencesKeyHandle")
    val spki = created.getValue("publicKeySpkiBase64")
    val rk = service.generateRecoveryKey()
    val wrapped = service.wrapKeysWithRecoveryKey(priv, prefs, rk)
    assertNotEquals(wrapped["privateKeySaltBase64"], wrapped["preferencesKeySaltBase64"])
    val recovered =
      service.unwrapKeysWithRecoveryKey(
        wrapped["wrappedPrivateKeyBase64"] as String,
        wrapped["privateKeySaltBase64"] as String,
        wrapped["wrappedPreferencesKeyBase64"] as String?,
        wrapped["preferencesKeySaltBase64"] as String?,
        rk,
      )
    assertEquals(spki, recovered["publicKeySpkiBase64"])
    service.store.releaseAll()
  }

  @Test fun splitCredentialWrapsOpensAndMovesDocuments() {
    val service = ConcordCryptoService(derive = ::fakeArgon2Str, deriveRaw = ::fakeArgon2)
    val realm = "11111111-1111-4111-8111-111111111111"
    fun derive(password: String): Map<String, String> {
      val subject = service.randomBytes(32)
      val salt = service.randomBytes(16)
      val descriptor = """["split-auth-wrap-v1","$realm","$subject",1,"$salt",65536,3,4]"""
      return service.deriveSplitCredential(password, descriptor, realm)
    }
    fun failure(block: () -> Any?) = (runCatching(block).exceptionOrNull() as? ConcordCryptoException)?.failure
    val first = derive("first")
    val second = derive("second")
    val key = service.createIdentityKey()
    val wrap = first.getValue("wrapKeyHandle")
    val wrapped = service.rewrapIdentityWithSplitWrapKey(key.getValue("privateKeyHandle"), wrap)
    val opened = service.unwrapIdentityWithSplitWrapKey(wrapped, wrap)
    assertEquals(key["publicKeySpkiBase64"], opened["publicKeySpkiBase64"])
    assertEquals(
      Failure.AUTHENTICATIONFAILED,
      failure { service.unwrapIdentityWithSplitWrapKey(wrapped, second.getValue("wrapKeyHandle")) })
    assertEquals(
      Failure.WRONGKEYKIND,
      failure { service.unwrapIdentityWithSplitWrapKey(wrapped, first.getValue("preferencesKeyHandle")) })

    val from = first.getValue("preferencesKeyHandle")
    val to = second.getValue("preferencesKeyHandle")
    // Not UTF-8, so a copy that goes through text would change it.
    val bytes = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte(), 0xFF.toByte(), 0x00)
    val old = Base64.getEncoder().encodeToString(ConcordCrypto.seal(bytes, service.store.preferencesKey(from)))
    val moved = service.reencryptBlob(old, from, to)
    assertArrayEquals(bytes, ConcordCrypto.open(Base64.getDecoder().decode(moved), service.store.preferencesKey(to)))
    assertEquals(Failure.AUTHENTICATIONFAILED, failure { service.reencryptBlob(old, to, from) })
    assertEquals(Failure.WRONGKEYKIND, failure { service.reencryptBlob(old, wrap, to) })
    for (count in listOf(0, 15, 33)) assertEquals(Failure.INVALIDINPUT, failure { service.randomBytes(count) })
    service.store.releaseAll()
  }

  @Test fun canonicalContextHandlesSolidusWithoutEscaping() {
    val uuid = "11111111-1111-4111-8111-111111111111"
    val nonceB64 = Base64.getEncoder().encodeToString(ByteArray(16) { 0xff.toByte() })
    val fields = listOf(uuid, "dm", uuid, uuid, uuid, 1L, nonceB64, 0L, 0L, 1L, 8_388_608L)
    val encoded = ConcordNonmediaV1.encodeContext("attachment-v4", fields)
    val text = String(encoded, Charsets.US_ASCII)
    assertTrue(text.contains(nonceB64))
    assertTrue(!text.contains("\\/"))
    val (tag, parsed) = ConcordNonmediaV1.parseContext(encoded)
    assertEquals("attachment-v4", tag)
    assertEquals(11, parsed.size)
  }

  @Test fun trustedRecoveryV2VectorsMatchPinnedBytes() {
    val json = javaClass.classLoader!!.getResourceAsStream("trusted-recovery-v2-vectors.json")!!.bufferedReader().readText()
    fun str(key: String): String =
      Regex(""""$key"\s*:\s*"([^"]+)"""").find(json)!!.groupValues[1]
    val dec = Base64.getDecoder()
    val reqScalar = dec.decode(str("requester_private_scalar"))
    val resScalar = dec.decode(str("responder_private_scalar"))
    val reqPub = dec.decode(str("requester_public_key"))
    val resPub = dec.decode(str("responder_public_key"))
    val transcript = dec.decode(str("canonical_transcript_base64"))
    val expectedHash = dec.decode(str("transcript_hash"))
    val expectedKey = dec.decode(str("encryption_key"))
    val expectedFp = str("fingerprint")
    val iv = dec.decode(str("iv"))
    val plaintext = dec.decode(str("plaintext"))
    val expectedPayload = dec.decode(str("encrypted_payload"))

    val spec =
      AlgorithmParameters.getInstance("EC").run {
        init(ECGenParameterSpec("secp384r1"))
        getParameterSpec(ECParameterSpec::class.java)
      }
    val kf = KeyFactory.getInstance("EC")
    val reqPriv = kf.generatePrivate(ECPrivateKeySpec(BigInteger(1, reqScalar), spec))
    val resPriv = kf.generatePrivate(ECPrivateKeySpec(BigInteger(1, resScalar), spec))

    val reqSession = ConcordRecovery.deriveTdrSession(reqPriv, resPub, transcript)
    val resSession = ConcordRecovery.deriveTdrSession(resPriv, reqPub, transcript)
    assertArrayEquals(expectedHash, reqSession.transcriptHash)
    assertArrayEquals(expectedKey, reqSession.encryptionKey)
    assertEquals(expectedFp, reqSession.fingerprint)
    assertEquals(expectedFp, resSession.fingerprint)

    val sealed = ConcordRecovery.encryptTdrApprovalWithIv(plaintext, resSession.encryptionKey, expectedHash, iv)
    assertArrayEquals(expectedPayload, sealed)
    assertArrayEquals(plaintext, ConcordRecovery.decryptTdrApproval(sealed, reqSession.encryptionKey, expectedHash))
  }

  @Test fun dpopDerToP1363AndFormatting() {
    // 32-byte r with leading 0x00 sign byte, 31-byte s left-padded to 32 bytes.
    val rVal = byteArrayOf(0x00.toByte()) + ByteArray(32) { 0x81.toByte() }
    val sVal = ByteArray(31) { 0x07.toByte() }
    val inner = byteArrayOf(0x02, rVal.size.toByte()) + rVal + byteArrayOf(0x02, sVal.size.toByte()) + sVal
    val der = byteArrayOf(0x30, inner.size.toByte()) + inner
    val raw = ConcordDPoP.derToP1363(der)
    assertEquals(64, raw.size)
    assertEquals(0x81.toByte(), raw[0])
    assertEquals(0x00.toByte(), raw[32])
    assertEquals(0x07.toByte(), raw[33])

    val pub64 = ByteArray(64) { (it + 1).toByte() }
    val (_, _, jkt) = ConcordDPoP.jwkThumbprint(pub64)
    assertEquals(43, jkt.length)
    val proof =
      ConcordDPoP.formatProof(pub64, "POST", "https://api.example.test/api/v1/auth/refresh", "rt", 1700000000L, "jti-1") {
        ByteArray(64) { 0xAA.toByte() }
      }
    assertEquals(3, proof.split('.').size)
    val claimsJson = String(Base64.getUrlDecoder().decode(proof.split('.')[1]), Charsets.US_ASCII)
    assertNotNull(Regex(""""rth":"[^"]+"""").find(claimsJson))
  }
}

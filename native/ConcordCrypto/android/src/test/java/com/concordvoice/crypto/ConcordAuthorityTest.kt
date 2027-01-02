package com.concordvoice.crypto

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PSSParameterSpec
import java.security.spec.RSAKeyGenParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private class InMemoryAuthorityBacking : AuthorityVaultBacking {
  val key = ByteArray(32).also { SecureRandom().nextBytes(it) }
  val store = HashMap<String, ByteArray>()

  override fun read(key: String): ByteArray? = store[key]?.copyOf()

  override fun write(key: String, bytes: ByteArray) {
    store[key] = bytes.copyOf()
  }

  override fun clearAll() = store.clear()

  override fun seal(plaintext: ByteArray, aad: ByteArray): ByteArray {
    val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
    cipher.updateAAD(aad)
    return byteArrayOf(0x01) + iv + cipher.doFinal(plaintext)
  }

  override fun open(ciphertext: ByteArray, aad: ByteArray): ByteArray {
    if (ciphertext.size < 1 + 12 + 16 || ciphertext[0] != 0x01.toByte()) {
      fail(Failure.HEADTAMPERED)
    }
    return try {
      val iv = ciphertext.copyOfRange(1, 13)
      val body = ciphertext.copyOfRange(13, ciphertext.size)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
      cipher.updateAAD(aad)
      cipher.doFinal(body)
    } catch (_: Exception) {
      fail(Failure.HEADTAMPERED)
    }
  }
}

class ConcordAuthorityTest {
  private val realmId = "11111111-1111-4111-8111-111111111111"
  private val accountId = "22222222-2222-4222-8222-222222222222"
  private val deviceId = "33333333-3333-4333-8333-333333333333"

  private fun b64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

  private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

  private fun derToP1363_48(der: ByteArray): ByteArray {
    var idx = 2
    if (der[1].toInt() and 0x80 != 0) idx++
    idx++ // 0x02
    val rLen = der[idx++].toInt() and 0xff
    val r = der.copyOfRange(idx, idx + rLen)
    idx += rLen + 1 // 0x02
    val sLen = der[idx++].toInt() and 0xff
    val s = der.copyOfRange(idx, idx + sLen)
    return fixed48(r) + fixed48(s)
  }

  private fun fixed48(bytes: ByteArray): ByteArray {
    val out = ByteArray(48)
    val srcStart = maxOf(0, bytes.size - 48)
    val copyLen = minOf(bytes.size, 48)
    bytes.copyInto(out, 48 - copyLen, srcStart, srcStart + copyLen)
    return out
  }

  private fun assertFailure(expected: Failure, block: () -> Unit) {
    try {
      block()
      throw AssertionError("Expected $expected")
    } catch (e: ConcordCryptoException) {
      assertEquals(expected, e.failure)
    }
  }

  @Test
  fun digestsAndCanonicalBase64() {
    val empty384 = ConcordAuthorityCrypto.sha384(ByteArray(0))
    assertEquals(48, empty384.size)
    assertEquals(
      "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b",
      hex(empty384),
    )
    val abc512 = ConcordAuthorityCrypto.sha512("abc".toByteArray(Charsets.UTF_8))
    assertEquals(64, abc512.size)
    assertEquals("ddaf35a193617aba", hex(abc512.copyOf(8)))
    assertFailure(Failure.INVALIDINPUT) { ConcordAuthorityCrypto.decodeCanonicalBase64("not base64!") }
    assertFailure(Failure.INVALIDINPUT) { ConcordAuthorityCrypto.decodeCanonicalBase64("", allowEmpty = false) }
    assertEquals(0, ConcordAuthorityCrypto.decodeCanonicalBase64("", allowEmpty = true).size)
  }

  @Test
  fun p384SignatureAndTlsPin() {
    val gen = KeyPairGenerator.getInstance("EC")
    gen.initialize(ECGenParameterSpec("secp384r1"))
    val pair = gen.generateKeyPair()
    val point = ConcordRecovery.encodeP384PublicKeyX963(pair.public as ECPublicKey)
    val msg = "concord-authority-p384-test".toByteArray(Charsets.UTF_8)
    val signer = Signature.getInstance("SHA384withECDSA")
    signer.initSign(pair.private)
    signer.update(msg)
    val der = signer.sign()
    val raw96 = derToP1363_48(der)
    assertEquals(96, raw96.size)
    assertTrue(ConcordAuthorityCrypto.verifyP384Signature(point, msg, raw96))

    assertFalse(ConcordAuthorityCrypto.verifyP384Signature(point, "other".toByteArray(), raw96))
    val flipped = raw96.copyOf().also { it[0] = (it[0].toInt() xor 0x01).toByte() }
    assertFalse(ConcordAuthorityCrypto.verifyP384Signature(point, msg, flipped))
    // ASN.1 DER rejected.
    assertFalse(ConcordAuthorityCrypto.verifyP384Signature(point, msg, der))
    // Hybrid & zero sig rejected.
    val hybrid = point.copyOf().also { it[0] = 0x06 }
    assertFalse(ConcordAuthorityCrypto.verifyP384Signature(hybrid, msg, raw96))
    assertFalse(ConcordAuthorityCrypto.verifyP384Signature(point, msg, ByteArray(96)))

    val pin = ConcordAuthorityCrypto.p384TlsPin(point)
    assertEquals(48, pin.size)
    assertArrayEquals(ConcordAuthorityCrypto.sha384((pair.public as ECPublicKey).encoded), pin)
    assertFailure(Failure.INVALIDINPUT) { ConcordAuthorityCrypto.p384TlsPin(hybrid) }
  }

  @Test
  fun rsaEkSpkiAndPssSha256() {
    val gen = KeyPairGenerator.getInstance("RSA")
    gen.initialize(RSAKeyGenParameterSpec(4096, RSAKeyGenParameterSpec.F4))
    val pair = gen.generateKeyPair()
    val spki = pair.public.encoded
    assertEquals(550, spki.size)
    assertTrue(ConcordAuthorityCrypto.validateRsa4096EkSpki(spki))
    assertFalse(ConcordAuthorityCrypto.validateRsa4096EkSpki(spki + byteArrayOf(0x00)))

    val msg = "legacy-ek-pop-test".toByteArray(Charsets.UTF_8)
    val pss = Signature.getInstance("RSASSA-PSS")
    pss.setParameter(PSSParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, 32, 1))
    pss.initSign(pair.private)
    pss.update(msg)
    val sig = pss.sign()
    assertEquals(512, sig.size)
    assertTrue(ConcordAuthorityCrypto.verifyRsaPssSha256(spki, msg, sig))
    assertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki, "bad".toByteArray(), sig))
    assertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki, msg, sig.copyOf(511)))

    // Wrong saltLen (20) rejected.
    val wrongSalt = Signature.getInstance("RSASSA-PSS")
    wrongSalt.setParameter(PSSParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, 20, 1))
    wrongSalt.initSign(pair.private)
    wrongSalt.update(msg)
    assertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki, msg, wrongSalt.sign()))
  }

  @Test
  fun deviceWrapRoundTripAndNegativeChecks() {
    val service = ConcordCryptoService()
    val dkx = service.generateAuthorityDkxKeyPair()
    val dkxHandle = dkx["privateKeyHandle"]!!
    val dkxPubB64 = dkx["publicKeyBase64"]!!

    val rsaGen = KeyPairGenerator.getInstance("RSA")
    rsaGen.initialize(RSAKeyGenParameterSpec(4096, RSAKeyGenParameterSpec.F4))
    val ekPair = rsaGen.generateKeyPair()
    val ekHandle = service.store.add(ConcordKeyStore.Entry.RsaPrivate(ekPair.private))

    val ecGen = KeyPairGenerator.getInstance("EC")
    ecGen.initialize(ECGenParameterSpec("secp384r1"))
    val rootPair = ecGen.generateKeyPair()
    val rootPub97 = ConcordRecovery.encodeP384PublicKeyX963(rootPair.public as ECPublicKey)
    val rootHandle = service.store.add(ConcordKeyStore.Entry.AuthorityRoot(rootPair.private, rootPub97))

    val digest = ConcordAuthorityCrypto.sha384("entry".toByteArray())
    val digestB64 = b64(digest)
    val sealed =
      service.sealDeviceWrap(
        realmId, accountId, deviceId, dkxPubB64, digestB64, ekHandle, rootHandle,
      )
    val beforeOpen = service.store.count
    val opened =
      service.openDeviceWrap(
        dkxHandle, realmId, accountId, deviceId, digestB64,
        sealed["epkBase64"]!!, sealed["nonceBase64"]!!, sealed["ciphertextBase64"]!!,
        expectRoot = true,
        expectedRootPointBase64 = b64(rootPub97),
        expectedEkSpkiBase64 = b64(ekPair.public.encoded),
      )
    assertEquals(beforeOpen + 2, service.store.count)
    assertNotNull(opened["rootPrivateKeyHandle"])

    // Wrong key kind fails closed.
    assertFailure(Failure.WRONGKEYKIND) {
      service.openDeviceWrap(
        rootHandle, realmId, accountId, deviceId, digestB64,
        sealed["epkBase64"]!!, sealed["nonceBase64"]!!, sealed["ciphertextBase64"]!!,
        true, b64(rootPub97), b64(ekPair.public.encoded),
      )
    }

    // Check 2 mismatch allocates zero handles.
    val beforeFail = service.store.count
    assertFailure(Failure.AUTHENTICATIONFAILED) {
      service.openDeviceWrap(
        dkxHandle, realmId, accountId, deviceId, digestB64,
        sealed["epkBase64"]!!, sealed["nonceBase64"]!!, sealed["ciphertextBase64"]!!,
        false, null, b64(ekPair.public.encoded),
      )
    }
    assertEquals(beforeFail, service.store.count)

    // Lying [1] publicKey rejected.
    val otherPair = ecGen.generateKeyPair()
    val otherPub97 = ConcordRecovery.encodeP384PublicKeyX963(otherPair.public as ECPublicKey)
    val lying =
      ConcordAuthorityCrypto.encodeCanonicalP384Pkcs8(rootPair.private as ECPrivateKey, rootPub97)
    otherPub97.copyInto(lying, 88)
    val (ephPriv, ephPub) = ConcordAuthorityCrypto.generateP384DkxKeyPair()
    val badSeal =
      ConcordAuthorityCrypto.sealWrapDeterministic(
        ephPriv, ephPub, ByteArray(12) { 0x11 },
        realmId, accountId, deviceId,
        ConcordAuthorityCrypto.decodeCanonicalBase64(dkxPubB64), digest,
        lying, ConcordCrypto.pkcs8(ekPair.private),
      )
    assertFailure(Failure.AUTHENTICATIONFAILED) {
      service.openDeviceWrap(
        dkxHandle, realmId, accountId, deviceId, digestB64,
        b64(badSeal.first), b64(badSeal.second), b64(badSeal.third),
        true, b64(otherPub97), b64(ekPair.public.encoded),
      )
    }
    assertEquals(beforeFail, service.store.count)
  }

  private fun makeChainHeadB64(seq: Int, marker: String): String {
    val headResultB64: String
    val seqIndex: String
    if (seq == 0) {
      headResultB64 = ""
      seqIndex = "[]"
    } else {
      val res = MutableList(27) { "\"\"" }
      res[0] = "\"concord-account-authority\""
      res[1] = "1"
      res[2] = "\"result\""
      res[3] = "\"$realmId\""
      res[4] = "\"$accountId\""
      res[5] = "\"$marker\""
      res[9] = "$seq"
      headResultB64 = b64(("[${res.joinToString(",")}]").toByteArray(Charsets.UTF_8))
      seqIndex = "[${List(seq) { "\"\"" }.joinToString(",")}]"
    }
    val arr = MutableList(16) { "\"\"" }
    arr[0] = "\"concord-account-authority\""
    arr[1] = "1"
    arr[2] = "\"chain-head\""
    arr[3] = "\"$realmId\""
    arr[4] = "\"$accountId\""
    arr[5] = "\"$headResultB64\""
    arr[12] = seqIndex
    return b64(("[${arr.joinToString(",")}]").toByteArray(Charsets.UTF_8))
  }

  @Test
  fun monotonicAuthorityStoreAndTamperFailClosed() {
    val backing = InMemoryAuthorityBacking()
    val store = ConcordAuthorityStore(backing)
    val pin = b64(ByteArray(48) { 0xab.toByte() })

    assertNull(store.loadHead(realmId, accountId))
    val h0 = makeChainHeadB64(0, "g")
    store.saveHead(realmId, accountId, h0, null, false, "", "")
    val h1 = makeChainHeadB64(1, "a")
    store.saveHead(realmId, accountId, h1, null, true, pin, "")

    assertFailure(Failure.ROLLBACKREFUSED) {
      store.saveHead(realmId, accountId, h0, null, true, pin, "")
    }
    val h1Fork = makeChainHeadB64(1, "fork")
    assertFailure(Failure.ROLLBACKREFUSED) {
      store.saveHead(realmId, accountId, h1Fork, null, true, pin, "")
    }
    assertFailure(Failure.ROLLBACKREFUSED) {
      store.saveHead(realmId, accountId, h1, null, false, pin, "")
    }

    store.saveHighWater(realmId, 1L, 5L, 2L)
    assertEquals(RealmHighWater(1L, 5L, 2L), store.loadHighWater(realmId))
    assertFailure(Failure.ROLLBACKREFUSED) {
      store.saveHighWater(realmId, 1L, 4L, 9L)
    }

    val key = backing.store.keys.first { it.startsWith("head-") }
    val tampered = backing.store[key]!!.copyOf().also { it[it.lastIndex] = (it[it.lastIndex].toInt() xor 0xff).toByte() }
    backing.store[key] = tampered
    assertFailure(Failure.HEADTAMPERED) { store.loadHead(realmId, accountId) }
    // Still fails closed (never deleted).
    assertFailure(Failure.HEADTAMPERED) { store.loadHead(realmId, accountId) }
  }

  @Test
  fun rsaPssSha256SignAndVerifyRoundTrip() {
    val pair = java.security.KeyPairGenerator.getInstance("RSA").apply { initialize(4096) }.generateKeyPair()
    val spki = pair.public.encoded
    val message = "report/v1\ncanonical_version=1".toByteArray(Charsets.UTF_8)
    val signature = ConcordAuthorityCrypto.signRsaPssSha256(pair.private, message)
    assertEquals(ConcordAuthorityCrypto.RSA_PSS_SIG_LENGTH, signature.size)
    assertTrue(ConcordAuthorityCrypto.verifyRsaPssSha256(spki, message, signature))
    val tampered = message.copyOf().also { it[0] = (it[0].toInt() xor 0x01).toByte() }
    assertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki, tampered, signature))
  }
}

package com.concordvoice.crypto

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.NoSuchAlgorithmException
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPrivateKeySpec
import java.security.spec.MGF1ParameterSpec
import java.security.spec.PSSParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Account-Key Authority v1 native crypto primitives (Hosted ADR-0045).
 * Mirrors Swift ConcordAuthorityCrypto. Zero raw private keys, ECDH secrets, or HKDF keys leave native code.
 */
object ConcordAuthorityCrypto {
  const val P384_POINT_LENGTH = 97
  const val P384_SIG_LENGTH = 96
  const val P384_SCALAR_LENGTH = 48
  const val SHA384_LENGTH = 48
  const val SHA512_LENGTH = 64
  const val RSA_EK_SPKI_LENGTH = 550
  const val RSA_PSS_SIG_LENGTH = 512
  const val WRAP_NONCE_LENGTH = 12
  const val WRAP_TAG_LENGTH = 16
  const val MAX_WRAP_CIPHERTEXT_LENGTH = 4096
  const val MAX_WRAP_PLAINTEXT_LENGTH = 4080
  const val CANONICAL_P384_PKCS8_LENGTH = 185
  const val P384_SPKI_LENGTH = 120

  private val P384_N =
    BigInteger("ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973", 16)
  private val WRAP_INFO_PREFIX = "concord-device-wrap/v1\u0000".toByteArray(Charsets.UTF_8)
  private val ROOT_CHECK_PREFIX = "concord-device-secrets-check/v1\u0000".toByteArray(Charsets.UTF_8)

  private val EK_HDR =
    hexToBytes("30820222300d06092a864886f70d01010105000382020f003082020a0282020100")
  private val EK_TRL = hexToBytes("0203010001")

  private val P384_SPKI_PREFIX =
    hexToBytes("3076301006072a8648ce3d020106052b81040022036200")

  private val P384_PKCS8_PREFIX =
    hexToBytes("3081b6020100301006072a8648ce3d020106052b8104002204819e30819b0201010430")
  private val P384_PKCS8_PUB_TAG = hexToBytes("a164036200")

  private val UUID_REGEX =
    Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

  private val random = SecureRandom()

  fun isCanonicalUUID(value: String): Boolean = UUID_REGEX.matches(value)

  fun constantTimeEqual(a: ByteArray, b: ByteArray): Boolean {
    if (a.size != b.size) return false
    var diff = 0
    for (i in a.indices) diff = diff or (a[i].toInt() xor b[i].toInt())
    return diff == 0
  }

  fun decodeCanonicalBase64(base64: String, allowEmpty: Boolean = false): ByteArray {
    if (base64.isEmpty()) {
      if (allowEmpty) return ByteArray(0)
      fail(Failure.INVALIDINPUT)
    }
    val decoded =
      try {
        Base64.getDecoder().decode(base64)
      } catch (_: IllegalArgumentException) {
        fail(Failure.INVALIDINPUT)
      }
    if (Base64.getEncoder().encodeToString(decoded) != base64) fail(Failure.INVALIDINPUT)
    return decoded
  }

  fun sha384(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-384").digest(data)

  fun sha512(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-512").digest(data)

  fun validateRsa4096EkSpki(spki: ByteArray): Boolean {
    if (spki.size != RSA_EK_SPKI_LENGTH) return false
    if (!spki.copyOfRange(0, 33).contentEquals(EK_HDR)) return false
    if (!spki.copyOfRange(545, 550).contentEquals(EK_TRL)) return false
    if ((spki[33].toInt() and 0x80) == 0) return false
    return runCatching {
      val pubKey = ConcordCrypto.publicKey(spki) as? RSAPublicKey ?: return false
      if (pubKey.modulus.bitLength() != 4096 || pubKey.publicExponent != BigInteger.valueOf(65537)) {
        return false
      }
      pubKey.encoded.contentEquals(spki)
    }.getOrDefault(false)
  }

  fun p384TlsPin(point: ByteArray): ByteArray {
    val pubKey =
      runCatching { ConcordRecovery.decodeP384PublicKeyX963(point) }
        .getOrElse { fail(Failure.INVALIDINPUT) }
    val encoded = pubKey.encoded
    if (encoded.size != P384_SPKI_LENGTH ||
      !encoded.copyOfRange(0, 23).contentEquals(P384_SPKI_PREFIX) ||
      !encoded.copyOfRange(23, 120).contentEquals(point)
    ) {
      fail(Failure.INVALIDINPUT)
    }
    return sha384(encoded)
  }

  /**
   * ECDSA P-384 / SHA-384 verification over raw message bytes with 96-byte IEEE P1363 r || s.
   * Uses universal SHA384withECDSA + explicit p1363ToDer48 for API 26+ and JVM SunEC parity.
   */
  fun verifyP384Signature(point: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
    if (point.size != P384_POINT_LENGTH || point[0] != 0x04.toByte() || signature.size != P384_SIG_LENGTH) {
      return false
    }
    return runCatching {
      val pubKey = ConcordRecovery.decodeP384PublicKeyX963(point)
      val derSig = p1363ToDer48(signature) ?: return false
      val sig = Signature.getInstance("SHA384withECDSA")
      sig.initVerify(pubKey)
      sig.update(message)
      sig.verify(derSig)
    }.getOrDefault(false)
  }

  internal fun p1363ToDer48(sig96: ByteArray): ByteArray? {
    if (sig96.size != P384_SIG_LENGTH) return null
    val r = BigInteger(1, sig96.copyOfRange(0, 48))
    val s = BigInteger(1, sig96.copyOfRange(48, 96))
    if (r < BigInteger.ONE || r >= P384_N || s < BigInteger.ONE || s >= P384_N) return null
    val derR = encodeDerUnsignedInt(r.toByteArray())
    val derS = encodeDerUnsignedInt(s.toByteArray())
    val bodyLen = 2 + derR.size + 2 + derS.size
    val out = ByteArray(2 + bodyLen)
    out[0] = 0x30.toByte()
    out[1] = bodyLen.toByte()
    var off = 2
    out[off++] = 0x02.toByte()
    out[off++] = derR.size.toByte()
    derR.copyInto(out, off)
    off += derR.size
    out[off++] = 0x02.toByte()
    out[off++] = derS.size.toByte()
    derS.copyInto(out, off)
    return out
  }

  private fun encodeDerUnsignedInt(bytes: ByteArray): ByteArray {
    var start = 0
    while (start < bytes.size - 1 && bytes[start] == 0.toByte() && (bytes[start + 1].toInt() and 0x80) == 0) {
      start++
    }
    return bytes.copyOfRange(start, bytes.size)
  }

  private fun pssSignature(): Signature =
    try {
      Signature.getInstance("RSASSA-PSS")
    } catch (_: NoSuchAlgorithmException) {
      Signature.getInstance("SHA256withRSA/PSS")
    }

  /** Legacy RSA-PSS (SHA-256, MGF1-SHA-256, saltLen=32, trailer=1) signing with a 4096-bit EK private key. */
  fun signRsaPssSha256(privateKey: PrivateKey, message: ByteArray): ByteArray {
    val sig = pssSignature()
    sig.setParameter(PSSParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, 32, 1))
    sig.initSign(privateKey)
    sig.update(message)
    val out = sig.sign()
    if (out.size != RSA_PSS_SIG_LENGTH) fail(Failure.INVALIDINPUT)
    return out
  }

  /** Legacy RSA-PSS (SHA-256, MGF1-SHA-256, saltLen=32, trailer=1) against canonical 550B EK SPKI. */
  fun verifyRsaPssSha256(spki: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
    if (!validateRsa4096EkSpki(spki) || signature.size != RSA_PSS_SIG_LENGTH) return false
    return runCatching {
      val pubKey = ConcordCrypto.publicKey(spki)
      val sig = pssSignature()
      sig.setParameter(PSSParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, 32, 1))
      sig.initVerify(pubKey)
      sig.update(message)
      sig.verify(signature)
    }.getOrDefault(false)
  }

  fun p384ParamSpec(): ECParameterSpec {
    val params = AlgorithmParameters.getInstance("EC")
    params.init(ECGenParameterSpec("secp384r1"))
    return params.getParameterSpec(ECParameterSpec::class.java)
  }

  /** Parses strict canonical 185-byte P-384 PKCS#8 into (scalar d [48B], embedded public point Q [97B]). */
  fun parseCanonicalP384Pkcs8(der: ByteArray): Pair<ByteArray, ByteArray> {
    if (der.size != CANONICAL_P384_PKCS8_LENGTH) fail(Failure.AUTHENTICATIONFAILED)
    if (!der.copyOfRange(0, 35).contentEquals(P384_PKCS8_PREFIX) ||
      !der.copyOfRange(83, 88).contentEquals(P384_PKCS8_PUB_TAG) ||
      der[88] != 0x04.toByte()
    ) {
      fail(Failure.AUTHENTICATIONFAILED)
    }
    val scalar = der.copyOfRange(35, 83)
    val pub = der.copyOfRange(88, 185)
    val d = BigInteger(1, scalar)
    if (d < BigInteger.ONE || d >= P384_N) {
      scalar.fill(0)
      fail(Failure.AUTHENTICATIONFAILED)
    }
    runCatching { ConcordRecovery.decodeP384PublicKeyX963(pub) }
      .getOrElse {
        scalar.fill(0)
        fail(Failure.AUTHENTICATIONFAILED)
      }
    return scalar to pub
  }

  fun encodeCanonicalP384Pkcs8(privateKey: ECPrivateKey, publicPoint97: ByteArray): ByteArray {
    if (publicPoint97.size != P384_POINT_LENGTH || publicPoint97[0] != 0x04.toByte()) {
      fail(Failure.INVALIDINPUT)
    }
    val scalar = bigIntToFixed48(privateKey.s)
    val out = ByteArray(CANONICAL_P384_PKCS8_LENGTH)
    try {
      P384_PKCS8_PREFIX.copyInto(out, 0)
      scalar.copyInto(out, 35)
      P384_PKCS8_PUB_TAG.copyInto(out, 83)
      publicPoint97.copyInto(out, 88)
      return out
    } finally {
      scalar.fill(0)
    }
  }

  fun generateP384DkxKeyPair(): Pair<PrivateKey, ByteArray> {
    val gen = KeyPairGenerator.getInstance("EC")
    gen.initialize(ECGenParameterSpec("secp384r1"), random)
    val pair = gen.generateKeyPair()
    val pub = pair.public as java.security.interfaces.ECPublicKey
    return pair.private to ConcordRecovery.encodeP384PublicKeyX963(pub)
  }

  fun encodeDeviceSecrets(rootPkcs8: ByteArray, ekPkcs8: ByteArray): ByteArray {
    val rootB64 = Base64.getEncoder().encodeToString(rootPkcs8)
    val ekB64 = Base64.getEncoder().encodeToString(ekPkcs8)
    val bytes =
      """["concord-account-authority",1,"device-secrets","$rootB64","$ekB64"]"""
        .toByteArray(Charsets.UTF_8)
    if (bytes.size > MAX_WRAP_PLAINTEXT_LENGTH) fail(Failure.INVALIDINPUT)
    return bytes
  }

  fun decodeDeviceSecrets(bytes: ByteArray): Pair<ByteArray, ByteArray> {
    if (bytes.size > MAX_WRAP_PLAINTEXT_LENGTH) fail(Failure.AUTHENTICATIONFAILED)
    val text = String(bytes, Charsets.UTF_8)
    val regex =
      Regex("""^\["concord-account-authority",1,"device-secrets","([A-Za-z0-9+/=]*)","([A-Za-z0-9+/=]+)"\]$""")
    val match = regex.matchEntire(text) ?: fail(Failure.AUTHENTICATIONFAILED)
    val root = decodeCanonicalBase64(match.groupValues[1], allowEmpty = true)
    val ek = decodeCanonicalBase64(match.groupValues[2], allowEmpty = false)
    val canonical = encodeDeviceSecrets(root, ek)
    if (!constantTimeEqual(canonical, bytes)) {
      root.fill(0)
      ek.fill(0)
      fail(Failure.AUTHENTICATIONFAILED)
    }
    return root to ek
  }

  fun wrapInfo(
    realmId: String, accountId: String, recipientDeviceId: String,
    epk: ByteArray, recipientDkx: ByteArray,
  ): ByteArray =
    WRAP_INFO_PREFIX +
      realmId.toByteArray(Charsets.UTF_8) +
      accountId.toByteArray(Charsets.UTF_8) +
      recipientDeviceId.toByteArray(Charsets.UTF_8) +
      epk +
      recipientDkx

  fun wrapAad(
    realmId: String, accountId: String, recipientDeviceId: String,
    deviceEntryDigest: ByteArray, epk: ByteArray, nonce: ByteArray,
  ): ByteArray =
    realmId.toByteArray(Charsets.UTF_8) +
      accountId.toByteArray(Charsets.UTF_8) +
      recipientDeviceId.toByteArray(Charsets.UTF_8) +
      deviceEntryDigest +
      epk +
      nonce

  private fun hmacSha384(key: ByteArray, data: ByteArray): ByteArray {
    val mac = Mac.getInstance("HmacSHA384")
    mac.init(SecretKeySpec(key, "HmacSHA384"))
    return mac.doFinal(data)
  }

  fun hkdfSha384(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int = 32): ByteArray {
    val prk = hmacSha384(salt, ikm)
    try {
      val okm = ByteArray(length)
      var prev = ByteArray(0)
      var offset = 0
      var counter = 1
      while (offset < length) {
        val t = hmacSha384(prk, prev + info + byteArrayOf(counter.toByte()))
        val copy = minOf(t.size, length - offset)
        t.copyInto(okm, offset, 0, copy)
        prev.fill(0)
        prev = t
        offset += copy
        counter++
      }
      prev.fill(0)
      return okm
    } finally {
      prk.fill(0)
    }
  }

  private fun ecdhP384(privateKey: PrivateKey, peerPoint97: ByteArray): ByteArray {
    val peerPub = ConcordRecovery.decodeP384PublicKeyX963(peerPoint97)
    val ka = KeyAgreement.getInstance("ECDH")
    ka.init(privateKey)
    ka.doPhase(peerPub, true)
    val secret = ka.generateSecret()
    if (secret.size == 48) return secret
    val padded = ByteArray(48)
    val srcStart = maxOf(0, secret.size - 48)
    val copyLen = minOf(secret.size, 48)
    secret.copyInto(padded, 48 - copyLen, srcStart, srcStart + copyLen)
    secret.fill(0)
    return padded
  }

  internal fun sealWrapDeterministic(
    ephemeralPrivate: PrivateKey,
    ephemeralPublic97: ByteArray,
    nonce: ByteArray,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    recipientDkx: ByteArray,
    deviceEntryDigest: ByteArray,
    rootPkcs8: ByteArray,
    ekPkcs8: ByteArray,
  ): Triple<ByteArray, ByteArray, ByteArray> {
    if (!isCanonicalUUID(realmId) || !isCanonicalUUID(accountId) || !isCanonicalUUID(recipientDeviceId) ||
      deviceEntryDigest.size != SHA384_LENGTH ||
      recipientDkx.size != P384_POINT_LENGTH || recipientDkx[0] != 0x04.toByte() ||
      nonce.size != WRAP_NONCE_LENGTH ||
      ekPkcs8.isEmpty()
    ) {
      fail(Failure.INVALIDINPUT)
    }
    val plaintext = encodeDeviceSecrets(rootPkcs8, ekPkcs8)
    val shared = ecdhP384(ephemeralPrivate, recipientDkx)
    val info = wrapInfo(realmId, accountId, recipientDeviceId, ephemeralPublic97, recipientDkx)
    val aad = wrapAad(realmId, accountId, recipientDeviceId, deviceEntryDigest, ephemeralPublic97, nonce)
    val aesKey = hkdfSha384(shared, deviceEntryDigest, info, 32)
    try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(aesKey, "AES"), GCMParameterSpec(128, nonce))
      cipher.updateAAD(aad)
      val ct = cipher.doFinal(plaintext)
      if (ct.size > MAX_WRAP_CIPHERTEXT_LENGTH) fail(Failure.INVALIDINPUT)
      return Triple(ephemeralPublic97.copyOf(), nonce.copyOf(), ct)
    } finally {
      plaintext.fill(0)
      shared.fill(0)
      aesKey.fill(0)
    }
  }

  fun openWrapAndVerify(
    dkxPrivateKey: PrivateKey,
    dkxPublicPoint97: ByteArray,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    deviceEntryDigest: ByteArray,
    epk: ByteArray,
    nonce: ByteArray,
    ciphertext: ByteArray,
    expectRoot: Boolean,
    expectedRootPoint: ByteArray?,
    expectedEkSpki: ByteArray,
  ): Pair<PrivateKey, Pair<ECPrivateKey, ByteArray>?> {
    if (!isCanonicalUUID(realmId) || !isCanonicalUUID(accountId) || !isCanonicalUUID(recipientDeviceId) ||
      deviceEntryDigest.size != SHA384_LENGTH ||
      epk.size != P384_POINT_LENGTH || epk[0] != 0x04.toByte() ||
      nonce.size != WRAP_NONCE_LENGTH ||
      ciphertext.size < WRAP_TAG_LENGTH || ciphertext.size > MAX_WRAP_CIPHERTEXT_LENGTH ||
      !validateRsa4096EkSpki(expectedEkSpki)
    ) {
      fail(Failure.AUTHENTICATIONFAILED)
    }
    if (expectRoot) {
      if (expectedRootPoint == null || expectedRootPoint.size != P384_POINT_LENGTH || expectedRootPoint[0] != 0x04.toByte()) {
        fail(Failure.AUTHENTICATIONFAILED)
      }
    }
    val shared =
      runCatching { ecdhP384(dkxPrivateKey, epk) }
        .getOrElse { fail(Failure.AUTHENTICATIONFAILED) }
    val info = wrapInfo(realmId, accountId, recipientDeviceId, epk, dkxPublicPoint97)
    val aad = wrapAad(realmId, accountId, recipientDeviceId, deviceEntryDigest, epk, nonce)
    val aesKey = hkdfSha384(shared, deviceEntryDigest, info, 32)
    val plaintext =
      try {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(aesKey, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(aad)
        cipher.doFinal(ciphertext)
      } catch (_: Exception) {
        fail(Failure.AUTHENTICATIONFAILED)
      } finally {
        shared.fill(0)
        aesKey.fill(0)
      }
    try {
      val (rootPkcs8, ekPkcs8) = decodeDeviceSecrets(plaintext)
      try {
        if (rootPkcs8.isNotEmpty() != expectRoot || ekPkcs8.isEmpty()) {
          fail(Failure.AUTHENTICATIONFAILED)
        }
        var verifiedRoot: Pair<ECPrivateKey, ByteArray>? = null
        if (expectRoot && expectedRootPoint != null) {
          val (scalar, embeddedPub) = parseCanonicalP384Pkcs8(rootPkcs8)
          try {
            if (!constantTimeEqual(embeddedPub, expectedRootPoint)) fail(Failure.AUTHENTICATIONFAILED)
            val kf = KeyFactory.getInstance("EC")
            val rootKey =
              kf.generatePrivate(ECPrivateKeySpec(BigInteger(1, scalar), p384ParamSpec())) as ECPrivateKey
            val checkMsg = ROOT_CHECK_PREFIX + deviceEntryDigest
            val signer = Signature.getInstance("SHA384withECDSA")
            signer.initSign(rootKey)
            signer.update(checkMsg)
            val derSig = signer.sign()
            val expectedPub = ConcordRecovery.decodeP384PublicKeyX963(expectedRootPoint)
            val verifier = Signature.getInstance("SHA384withECDSA")
            verifier.initVerify(expectedPub)
            verifier.update(checkMsg)
            if (!verifier.verify(derSig)) fail(Failure.AUTHENTICATIONFAILED)
            verifiedRoot = rootKey to expectedRootPoint.copyOf()
          } finally {
            scalar.fill(0)
          }
        }
        val ekPriv =
          runCatching { ConcordCrypto.privateKey(ekPkcs8) }
            .getOrElse { fail(Failure.AUTHENTICATIONFAILED) }
        val reexported =
          runCatching { ConcordCrypto.pkcs8(ekPriv) }
            .getOrElse { fail(Failure.AUTHENTICATIONFAILED) }
        val pkcs8Ok = constantTimeEqual(reexported, ekPkcs8)
        reexported.fill(0)
        if (!pkcs8Ok) fail(Failure.AUTHENTICATIONFAILED)
        val ekPub =
          runCatching { ConcordCrypto.publicKey(expectedEkSpki) }
            .getOrElse { fail(Failure.AUTHENTICATIONFAILED) }
        val probe = ByteArray(32).also(random::nextBytes)
        var probeOut = ByteArray(0)
        try {
          val probeCt = ConcordCrypto.rsaEncrypt(probe, ekPub)
          probeOut = ConcordCrypto.rsaDecrypt(probeCt, ekPriv)
          if (!constantTimeEqual(probe, probeOut)) fail(Failure.AUTHENTICATIONFAILED)
        } catch (_: Exception) {
          fail(Failure.AUTHENTICATIONFAILED)
        } finally {
          probe.fill(0)
          probeOut.fill(0)
        }
        return ekPriv to verifiedRoot
      } finally {
        rootPkcs8.fill(0)
        ekPkcs8.fill(0)
      }
    } finally {
      plaintext.fill(0)
    }
  }

  private fun bigIntToFixed48(value: BigInteger): ByteArray {
    val raw = value.toByteArray()
    val out = ByteArray(48)
    val srcStart = maxOf(0, raw.size - 48)
    val copyLen = minOf(raw.size, 48)
    raw.copyInto(out, 48 - copyLen, srcStart, srcStart + copyLen)
    raw.fill(0)
    return out
  }

  private fun hexToBytes(hex: String): ByteArray {
    val out = ByteArray(hex.length / 2)
    for (i in out.indices) {
      out[i] = hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
    }
    return out
  }
}

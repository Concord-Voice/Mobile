package com.concordvoice.crypto

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.WindowManager
import android.webkit.MimeTypeMap
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.UiThreadUtil
import java.io.File
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import javax.crypto.Cipher

/**
 * React Native bridge for ConcordCryptoService, the exact same surface as ConcordCryptoModule.swift.
 * Errors reject with a stable code only, never with key material, plaintext or a system message.
 */
class ConcordCryptoModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val service = ConcordCryptoService()
  private val strongBox = context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
  // One thread for Argon2id/PBKDF2/biometric/handle operations.
  private val executor = Executors.newSingleThreadExecutor()
  // Separate thread for attachment download/decrypt/upload.
  private val attachmentExecutor = Executors.newSingleThreadExecutor()
  /** Slow sites must not hold up attachments. */
  private val previewExecutor = Executors.newFixedThreadPool(4)
  // Separate thread for session vault and ADR-0050 DPoP signing (never blocked by biometrics).
  private val sessionExecutor = Executors.newSingleThreadExecutor()
  // Dedicated serial thread for Account-Key Authority verification & monotonic head storage.
  private val authorityExecutor = Executors.newSingleThreadExecutor()
  private val authorityStore =
    ConcordAuthorityStore(
      AndroidAuthorityVaultBacking(File(context.noBackupFilesDir, "concord-authority"), strongBox),
    )
  private val securityPrefs =
    context.getSharedPreferences("com.concordvoice.security", Context.MODE_PRIVATE)
  private val identities =
    ConcordIdentityVault(File(context.noBackupFilesDir, "concord-identity"), strongBox, ::authenticate)
  private val sessions = ConcordSessionVault(File(context.noBackupFilesDir, "concord-session.bin"))
  private val accountMemory = ConcordAccountMemory(File(context.noBackupFilesDir, "concord-accounts.json"))
  private val bindingVault = ConcordSessionBindingVault(strongBox)
  private val attachments = ConcordAttachmentFiles(File(context.cacheDir, "concord-attachments"))

  private var saving: Pair<File, Promise>? = null
  private var picking: Promise? = null
  private val activityListener =
    object : BaseActivityEventListener() {
      override fun onActivityResult(
        activity: Activity,
        requestCode: Int,
        resultCode: Int,
        data: Intent?,
      ) {
        if (requestCode == PICK_REQUEST) {
          val promise = picking ?: return
          picking = null
          val target = data?.data
          if (resultCode != Activity.RESULT_OK || target == null) return promise.resolve(null)
          val cleanAuthority = target.authority?.substringAfterLast('@')
          if (target.scheme != "content" || cleanAuthority.isNullOrEmpty() || cleanAuthority.equals("${context.packageName}.concordattachments", ignoreCase = true)) {
            return promise.reject("E_CONCORD_CRYPTO_INVALIDINPUT", "Crypto operation failed")
          }
          run(promise, attachmentExecutor) {
            var displayName = ""
            var sizeBytes = 0L
            context.contentResolver.query(
              target,
              arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
              null,
              null,
              null,
            )?.use { cursor ->
              if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                  displayName = cursor.getString(nameIdx) ?: ""
                }
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                  sizeBytes = cursor.getLong(sizeIdx).coerceAtLeast(0L)
                }
              }
            }
            val safeName =
              displayName
                .replace(Regex("[/\\\\\\u0000-\\u001F\\u007F\\u202A-\\u202E\\u2066-\\u2069]"), "")
                .trim()
                .take(120)
            val mimeType = context.contentResolver.getType(target) ?: "application/octet-stream"
            Arguments.createMap().apply {
              putString("uri", target.toString())
              putString("name", if (safeName.isNotEmpty()) safeName else "attachment")
              putString("mimeType", mimeType)
              putDouble("size", sizeBytes.toDouble())
            }
          }
          return
        }
        if (requestCode != SAVE_REQUEST) return
        val (file, promise) = saving ?: return
        saving = null
        val target = data?.data
        if (resultCode != Activity.RESULT_OK || target == null) return promise.resolve(false)
        if (!DocumentsContract.isDocumentUri(context, target)) {
          return promise.reject("E_CONCORD_CRYPTO_INVALIDINPUT", "Crypto operation failed")
        }
        run(promise, attachmentExecutor) {
          val output = context.contentResolver.openOutputStream(target) ?: fail(Failure.NOTFOUND)
          output.use { out -> file.inputStream().use { it.copyTo(out) } }
          true
        }
      }
    }

  init {
    attachmentExecutor.execute { attachments.clear() }
    context.addActivityEventListener(activityListener)
  }

  override fun getName() = "ConcordCryptoModule"

  override fun invalidate() {
    context.removeActivityEventListener(activityListener)
    UiThreadUtil.runOnUiThread {
      saving?.second?.resolve(false)
      saving = null
      picking?.resolve(null)
      picking = null
    }
    attachments.cancel()
    executor.shutdown()
    attachmentExecutor.shutdown()
    previewExecutor.shutdownNow()
    sessionExecutor.shutdown()
    authorityExecutor.shutdown()
    if (!authorityExecutor.awaitTermination(2, java.util.concurrent.TimeUnit.SECONDS)) {
      authorityExecutor.shutdownNow()
    }
    if (!executor.awaitTermination(2, java.util.concurrent.TimeUnit.SECONDS)) {
      executor.shutdownNow()
    }
    attachmentExecutor.shutdownNow()
    previewExecutor.shutdownNow()
    sessionExecutor.shutdownNow()
    service.store.releaseAll()
    super.invalidate()
  }

  private fun run(promise: Promise, on: ExecutorService = executor, body: () -> Any?) =
    on.execute {
      try {
        promise.resolve(body())
      } catch (e: ConcordCryptoException) {
        promise.reject("E_CONCORD_CRYPTO_${e.failure.name}", "Crypto operation failed")
      } catch (_: Throwable) {
        promise.reject("E_CONCORD_CRYPTO", "Crypto operation failed")
      }
    }

  private fun mapFromStrings(map: Map<String, String>) =
    Arguments.createMap().apply { map.forEach { (k, v) -> putString(k, v) } }

  private fun mapFromNullableStrings(map: Map<String, Any?>) =
    Arguments.createMap().apply {
      map.forEach { (k, v) ->
        when (v) {
          null -> putNull(k)
          is String -> putString(k, v)
          is Double -> putDouble(k, v)
          is Int -> putInt(k, v)
          else -> putString(k, v.toString())
        }
      }
    }

  private fun listFromReadableArray(array: ReadableArray?): List<Any> {
    if (array == null) return emptyList()
    return (0 until array.size()).map { i ->
      when (array.getType(i)) {
        ReadableType.String -> array.getString(i) ?: fail(Failure.INVALIDCONTEXT)
        ReadableType.Number -> array.getDouble(i)
        else -> fail(Failure.INVALIDCONTEXT)
      }
    }
  }

  private fun stringListFromReadableArray(array: ReadableArray): List<String> =
    (0 until array.size()).map { i ->
      if (array.getType(i) != ReadableType.String) fail(Failure.INVALIDINPUT)
      array.getString(i) ?: fail(Failure.INVALIDINPUT)
    }

  private fun requiredStringField(map: ReadableMap, key: String): String {
    if (!map.hasKey(key) || map.getType(key) != ReadableType.String) fail(Failure.INVALIDCONTEXT)
    return map.getString(key) ?: fail(Failure.INVALIDCONTEXT)
  }

  private fun baseContextFromMap(map: ReadableMap): ConcordNonmediaV1.AttachmentV4Base {
    val realm = requiredStringField(map, "realm")
    val scope = requiredStringField(map, "scope")
    val scopeId = requiredStringField(map, "scopeId")
    val fileId = requiredStringField(map, "fileId")
    val uploaderId = requiredStringField(map, "uploaderId")
    if (!map.hasKey("keyEpoch") || map.getType("keyEpoch") != ReadableType.Number) fail(Failure.INVALIDCONTEXT)
    val epoch = ConcordNonmediaV1.exactInt(map.getDouble("keyEpoch")) ?: fail(Failure.INVALIDCONTEXT)
    return ConcordNonmediaV1.AttachmentV4Base(realm, scope, scopeId, fileId, uploaderId, epoch)
  }

  private fun ensureBiometrics() {
    when (BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG)) {
      BiometricManager.BIOMETRIC_SUCCESS -> Unit
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> fail(Failure.NOBIOMETRICS)
      else -> fail(Failure.NOSECUREHARDWARE)
    }
  }

  // MARK: Identity (backward-compatible + preferences bundle)

  @ReactMethod
  fun unlockIdentity(password: String, saltBase64: String, wrappedPrivateKeyBase64: String, promise: Promise) =
    run(promise) { service.unlockIdentity(password, saltBase64, wrappedPrivateKeyBase64) }

  @ReactMethod
  fun unlockIdentityWithPreferences(
    password: String,
    saltBase64: String,
    wrappedPrivateKeyBase64: String,
    keyDerivationAlg: String,
    promise: Promise,
  ) =
    run(promise) {
      mapFromStrings(service.unlockIdentityWithPreferences(password, saltBase64, wrappedPrivateKeyBase64, keyDerivationAlg))
    }

  @ReactMethod
  fun createIdentity(password: String, promise: Promise) =
    run(promise) { mapFromStrings(service.createIdentity(password)) }

  @ReactMethod
  fun publicKeySpki(privateKeyHandle: String, promise: Promise) =
    run(promise) { service.publicKeySpki(privateKeyHandle) }

  // MARK: Channel Keys, Messages & Blobs

  @ReactMethod fun generateChannelKey(promise: Promise) = run(promise) { service.generateChannelKey() }

  @ReactMethod
  fun unwrapChannelKey(wrappedKeyBase64: String, privateKeyHandle: String, promise: Promise) =
    run(promise) { service.unwrapChannelKey(wrappedKeyBase64, privateKeyHandle) }

  @ReactMethod
  fun wrapChannelKey(channelKeyHandle: String, publicKeySpkiBase64: String, promise: Promise) =
    run(promise) { service.wrapChannelKey(channelKeyHandle, publicKeySpkiBase64) }

  @ReactMethod
  fun encryptMessage(plaintext: String, channelKeyHandle: String, promise: Promise) =
    run(promise) { service.encryptMessage(plaintext, channelKeyHandle) }

  @ReactMethod
  fun decryptMessage(ciphertextBase64: String, channelKeyHandle: String, promise: Promise) =
    run(promise) { service.decryptMessage(ciphertextBase64, channelKeyHandle) }

  @ReactMethod
  fun encryptBlob(plaintextJson: String, preferencesKeyHandle: String, promise: Promise) =
    run(promise) { service.encryptBlob(plaintextJson, preferencesKeyHandle) }

  @ReactMethod
  fun decryptBlob(ciphertextBase64: String, preferencesKeyHandle: String, promise: Promise) =
    run(promise) { service.decryptBlob(ciphertextBase64, preferencesKeyHandle) }

  @ReactMethod fun releaseKey(handle: String, promise: Promise) = run(promise) { service.store.release(handle); null }

  @ReactMethod
  fun releaseAll(promise: Promise) =
    run(promise) {
      authorityExecutor.submit { service.store.releaseAll() }.get()
      null
    }

  // MARK: Biometric Identity Vault

  @ReactMethod
  fun persistIdentity(privateKeyHandle: String, account: String, promise: Promise) =
    run(promise) {
      ensureBiometrics()
      identities.save(service.store.rsaPrivate(privateKeyHandle), account, "Turn on biometric unlock")
      null
    }

  @ReactMethod
  fun persistIdentityWithPreferences(
    privateKeyHandle: String,
    preferencesKeyHandle: String?,
    account: String,
    promise: Promise,
  ) =
    run(promise) {
      ensureBiometrics()
      val prefs = preferencesKeyHandle?.let { service.store.preferencesKeyCopy(it) }
      try {
        identities.saveBundle(service.store.rsaPrivate(privateKeyHandle), prefs, account, "Turn on biometric unlock")
      } finally {
        prefs?.fill(0)
      }
      null
    }

  @ReactMethod
  fun loadIdentity(account: String, reason: String, allowUI: Boolean, promise: Promise) =
    run(promise) {
      service.store.add(ConcordKeyStore.Entry.RsaPrivate(identities.load(account, reason, allowUI)))
    }

  @ReactMethod
  fun loadIdentityWithPreferences(account: String, reason: String, allowUI: Boolean, promise: Promise) =
    run(promise) {
      val (privateKey, prefs) = identities.loadBundle(account, reason, allowUI)
      val spki = ConcordCrypto.spki(privateKey)
      Arguments.createMap().apply {
        putString("privateKeyHandle", service.store.add(ConcordKeyStore.Entry.RsaPrivate(privateKey)))
        if (prefs != null) {
          putString("preferencesKeyHandle", service.store.add(ConcordKeyStore.Entry.PreferencesKey(prefs)))
        } else {
          putNull("preferencesKeyHandle")
        }
        putString("publicKeySpkiBase64", java.util.Base64.getEncoder().encodeToString(spki))
      }
    }

  @ReactMethod
  fun deleteIdentity(account: String, promise: Promise) =
    run(promise) {
      identities.delete(account)
      null
    }

  // MARK: Session Vault & ADR-0050 Hardware DPoP Binding (sessionExecutor)

  @ReactMethod
  fun saveSession(record: String, promise: Promise) =
    run(promise, sessionExecutor) {
      sessions.save(record)
      null
    }

  @ReactMethod fun loadSession(promise: Promise) = run(promise, sessionExecutor) { sessions.load() }

  @ReactMethod
  fun saveAccountMemory(record: String, promise: Promise) =
    run(promise, sessionExecutor) {
      accountMemory.save(record)
      null
    }

  @ReactMethod fun loadAccountMemory(promise: Promise) = run(promise, sessionExecutor) { accountMemory.load() }

  @ReactMethod
  fun deleteSession(promise: Promise) =
    run(promise, sessionExecutor) {
      sessions.delete()
      null
    }

  @ReactMethod
  fun createSessionBindingKey(promise: Promise) =
    run(promise, sessionExecutor) {
      val (keyId, jkt) = bindingVault.createKey()
      Arguments.createMap().apply {
        putString("keyId", keyId)
        putString("jwkThumbprint", jkt)
      }
    }

  @ReactMethod
  fun signSessionRefreshProof(
    keyId: String,
    method: String,
    url: String,
    refreshToken: String?,
    iatSeconds: Double?,
    promise: Promise,
  ) =
    run(promise, sessionExecutor) {
      val iat = iatSeconds?.let {
        val v = byteCap(it, 0)
        if (v > ConcordNonmediaV1.MAX_SAFE_INT) fail(Failure.INVALIDINPUT)
        v
      }
      bindingVault.signProof(keyId, method, url, refreshToken, iat)
    }

  @ReactMethod
  fun deleteSessionBindingKey(keyId: String, promise: Promise) =
    run(promise, sessionExecutor) {
      bindingVault.deleteKey(keyId)
      null
    }

  @ReactMethod
  fun deleteAllSessionBindingKeys(promise: Promise) =
    run(promise, sessionExecutor) {
      bindingVault.deleteAllKeys()
      null
    }

  // MARK: ADR-0051 v1 Dormant Readers & Credential Primitives

  @ReactMethod
  fun parseCredentialDescriptor(authenticatedRealm: String, descriptorUtf8: String, promise: Promise) =
    run(promise) { mapFromNullableStrings(service.parseCredentialDescriptor(authenticatedRealm, descriptorUtf8)) }

  @ReactMethod
  fun channelKeyCapsuleLabel(fields: ReadableArray, promise: Promise) =
    run(promise) { service.channelKeyCapsuleLabel(listFromReadableArray(fields)) }

  @ReactMethod
  fun deriveSplitCredential(
    password: String,
    descriptorUtf8: String,
    authenticatedRealm: String,
    promise: Promise,
  ) =
    run(promise) { mapFromStrings(service.deriveSplitCredential(password, descriptorUtf8, authenticatedRealm)) }

  @ReactMethod
  fun computeLegacyLoginProof(
    password: String,
    mKib: Double,
    t: Double,
    p: Double,
    legacySaltBase64: String,
    realm: String,
    subjectBase64: String,
    emailUtf8: String,
    nonceBase64: String,
    promise: Promise,
  ) =
    run(promise) {
      val mVal = ConcordNonmediaV1.exactInt(mKib) ?: fail(Failure.WEAKPARAMETERS)
      val tVal = ConcordNonmediaV1.exactInt(t) ?: fail(Failure.WEAKPARAMETERS)
      val pVal = ConcordNonmediaV1.exactInt(p) ?: fail(Failure.WEAKPARAMETERS)
      service.computeLegacyLoginProof(password, mVal, tVal, pVal, legacySaltBase64, realm, subjectBase64, emailUtf8, nonceBase64)
    }

  @ReactMethod
  fun openUpgradeChallenge(
    challengeCiphertextBase64: String,
    ticketBase64: String,
    privateKeyHandle: String,
    promise: Promise,
  ) =
    run(promise) { service.openUpgradeChallenge(challengeCiphertextBase64, ticketBase64, privateKeyHandle) }

  @ReactMethod
  fun computeUpgradeProof(
    upgradeSecretHandle: String,
    ticketBase64: String,
    submissionFieldsUtf8: ReadableArray,
    promise: Promise,
  ) =
    run(promise) {
      service.computeUpgradeProof(upgradeSecretHandle, ticketBase64, stringListFromReadableArray(submissionFieldsUtf8))
    }

  @ReactMethod
  fun rewrapIdentityWithSplitWrapKey(privateKeyHandle: String, wrapKeyHandle: String, promise: Promise) =
    run(promise) { service.rewrapIdentityWithSplitWrapKey(privateKeyHandle, wrapKeyHandle) }

  @ReactMethod
  fun createIdentityKey(promise: Promise) = run(promise) { mapFromStrings(service.createIdentityKey()) }

  @ReactMethod
  fun unwrapIdentityWithSplitWrapKey(wrappedPrivateKeyBase64: String, wrapKeyHandle: String, promise: Promise) =
    run(promise) { mapFromStrings(service.unwrapIdentityWithSplitWrapKey(wrappedPrivateKeyBase64, wrapKeyHandle)) }

  @ReactMethod
  fun reencryptBlob(ciphertextBase64: String, fromKeyHandle: String, toKeyHandle: String, promise: Promise) =
    run(promise) { service.reencryptBlob(ciphertextBase64, fromKeyHandle, toKeyHandle) }

  @ReactMethod
  fun randomBytes(count: Double, promise: Promise) = run(promise) { service.randomBytes(count.toInt()) }

  @ReactMethod
  fun decryptMessageV1(envelope: String, channelKeyHandle: String, fields: ReadableArray, promise: Promise) =
    run(promise) { service.decryptMessageV1(envelope, channelKeyHandle, listFromReadableArray(fields)) }

  @ReactMethod
  fun decryptBlobV1(envelope: String, preferencesKeyHandle: String, fields: ReadableArray, promise: Promise) =
    run(promise) { service.decryptBlobV1(envelope, preferencesKeyHandle, listFromReadableArray(fields)) }

  @ReactMethod
  fun unwrapIdentityV1(envelope: String, wrapKeyHandle: String, fields: ReadableArray, promise: Promise) =
    run(promise) { mapFromStrings(service.unwrapIdentityV1(envelope, wrapKeyHandle, listFromReadableArray(fields))) }

  @ReactMethod
  fun unwrapRecoveryKeysV1(
    privateEnvelope: String,
    privateFields: ReadableArray,
    prefsEnvelope: String?,
    prefsFields: ReadableArray?,
    privateSaltBase64: String,
    prefsSaltBase64: String?,
    recoveryKeyBase58: String,
    promise: Promise,
  ) =
    run(promise) {
      mapFromNullableStrings(
        service.unwrapRecoveryKeysV1(
          privateEnvelope,
          listFromReadableArray(privateFields),
          prefsEnvelope,
          prefsFields?.let(::listFromReadableArray),
          privateSaltBase64,
          prefsSaltBase64,
          recoveryKeyBase58,
        ))
    }

  // MARK: Recovery Key & TDR v2

  @ReactMethod fun generateRecoveryKey(promise: Promise) = run(promise) { service.generateRecoveryKey() }

  @ReactMethod
  fun wrapKeysWithRecoveryKey(
    privateKeyHandle: String,
    preferencesKeyHandle: String?,
    recoveryKeyBase58: String,
    promise: Promise,
  ) =
    run(promise) {
      mapFromNullableStrings(service.wrapKeysWithRecoveryKey(privateKeyHandle, preferencesKeyHandle, recoveryKeyBase58))
    }

  @ReactMethod
  fun unwrapKeysWithRecoveryKey(
    wrappedPrivateKeyBase64: String,
    privateKeySaltBase64: String,
    wrappedPreferencesKeyBase64: String?,
    preferencesKeySaltBase64: String?,
    recoveryKeyBase58: String,
    promise: Promise,
  ) =
    run(promise) {
      mapFromNullableStrings(
        service.unwrapKeysWithRecoveryKey(
          wrappedPrivateKeyBase64,
          privateKeySaltBase64,
          wrappedPreferencesKeyBase64,
          preferencesKeySaltBase64,
          recoveryKeyBase58,
        ))
    }

  @ReactMethod fun sha256Base64(utf8Text: String, promise: Promise) = run(promise) { service.sha256Base64(utf8Text) }

  @ReactMethod
  fun generateDeviceRecoveryKeyPair(promise: Promise) =
    run(promise) { mapFromStrings(service.generateDeviceRecoveryKeyPair()) }

  @ReactMethod
  fun deriveDeviceRecoverySession(
    privateKeyHandle: String,
    peerPublicKeyBase64: String,
    canonicalTranscriptUtf8: String,
    promise: Promise,
  ) =
    run(promise) {
      mapFromStrings(
        service.deriveDeviceRecoverySession(privateKeyHandle, peerPublicKeyBase64, canonicalTranscriptUtf8))
    }

  @ReactMethod
  fun encryptDeviceRecoveryApproval(
    sessionKeyHandle: String,
    privateKeyHandle: String,
    transcriptHashBase64: String,
    promise: Promise,
  ) =
    run(promise) {
      service.encryptDeviceRecoveryApproval(sessionKeyHandle, privateKeyHandle, transcriptHashBase64)
    }

  @ReactMethod
  fun decryptDeviceRecoveryApproval(
    sessionKeyHandle: String,
    payloadBase64: String,
    transcriptHashBase64: String,
    promise: Promise,
  ) =
    run(promise) {
      mapFromStrings(service.decryptDeviceRecoveryApproval(sessionKeyHandle, payloadBase64, transcriptHashBase64))
    }

  // MARK: Attachments (Download, Decrypt, Streaming Upload)

  @ReactMethod
  fun downloadAttachment(url: String, headers: ReadableMap, maxBytes: Double, promise: Promise) =
    run(promise, attachmentExecutor) {
      val named = headers.toHashMap().mapValues { it.value as? String ?: fail(Failure.INVALIDINPUT) }
      mapFromNullableStrings(attachments.download(url, named, byteCap(maxBytes, 1)))
    }

  @ReactMethod
  fun decryptAttachment(id: String, channelKeyHandle: String, fileExtension: String, promise: Promise) =
    run(promise, attachmentExecutor) {
      val key = service.store.channelKeyCopy(channelKeyHandle)
      try {
        mapFromNullableStrings(attachments.decrypt(id, key, fileExtension))
      } finally {
        key.fill(0)
      }
    }

  @ReactMethod
  fun decryptAttachmentV4(
    id: String,
    channelKeyHandle: String,
    fileExtension: String,
    contextMap: ReadableMap,
    promise: Promise,
  ) =
    run(promise, attachmentExecutor) {
      val base = baseContextFromMap(contextMap)
      val key = service.store.channelKeyCopy(channelKeyHandle)
      try {
        mapFromNullableStrings(attachments.decryptV4(id, key, fileExtension, base))
      } finally {
        key.fill(0)
      }
    }

  @ReactMethod
  fun prepareAttachmentUpload(
    sourceUri: String,
    envelopeVersion: Double,
    maxPlaintextBytes: Double,
    promise: Promise,
  ) =
    run(promise, attachmentExecutor) {
      val version = ConcordNonmediaV1.exactInt(envelopeVersion)?.toInt() ?: fail(Failure.UNSUPPORTEDFORMAT)
      val cap = byteCap(maxPlaintextBytes, 1)
      val uri = Uri.parse(sourceUri)
      val authority = uri.authority
      if (uri.scheme != "content" || authority == null || authority.equals("${context.packageName}.concordattachments", ignoreCase = true)) {
        fail(Failure.INVALIDINPUT)
      }
      mapFromNullableStrings(
        attachments.prepareUploadStream(
          { context.contentResolver.openInputStream(uri) ?: fail(Failure.NOTFOUND) },
          version,
          cap,
        ))
    }

  @ReactMethod
  fun encryptAttachmentChunk(
    uploadId: String,
    chunkIndex: Double,
    channelKeyHandle: String,
    promise: Promise,
  ) =
    run(promise, attachmentExecutor) {
      val idx = byteCap(chunkIndex, 0)
      val key = service.store.channelKeyCopy(channelKeyHandle)
      try {
        mapFromNullableStrings(attachments.encryptUploadChunk(uploadId, idx, key))
      } finally {
        key.fill(0)
      }
    }

  @ReactMethod
  fun uploadAttachmentChunk(
    uploadId: String,
    partId: String,
    url: String,
    headers: ReadableMap,
    promise: Promise,
  ) =
    run(promise, attachmentExecutor) {
      val named = headers.toHashMap().mapValues { it.value as? String ?: fail(Failure.INVALIDINPUT) }
      mapFromNullableStrings(attachments.uploadChunk(uploadId, partId, url, named))
    }

  @ReactMethod
  fun resetAttachmentUpload(uploadId: String, promise: Promise) =
    run(promise, attachmentExecutor) {
      attachments.resetUpload(uploadId)
      null
    }

  @ReactMethod
  fun disposeAttachmentUpload(uploadId: String, promise: Promise) {
    attachments.cancel()
    run(promise, attachmentExecutor) {
      attachments.disposeUpload(uploadId)
      null
    }
  }

  @ReactMethod
  fun readAttachmentText(uri: String, maxBytes: Double, promise: Promise) =
    run(promise, attachmentExecutor) { attachments.readText(uri, byteCap(maxBytes, 0)) }

  @ReactMethod
  fun clearAttachments(promise: Promise) {
    attachments.cancel()
    run(promise, attachmentExecutor) {
      attachments.clear()
      null
    }
  }

  @ReactMethod
  fun attachmentImageSize(uri: String, promise: Promise) =
    run(promise, attachmentExecutor) {
      val file = attachments.fileFor(uri) ?: fail(Failure.INVALIDINPUT)
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(file.path, bounds)
      Arguments.createMap().apply {
        putInt("width", maxOf(bounds.outWidth, 0))
        putInt("height", maxOf(bounds.outHeight, 0))
      }
    }

  @ReactMethod
  fun deleteAttachment(uri: String, promise: Promise) =
    run(promise, attachmentExecutor) {
      attachments.delete(uri)
      null
    }

  @ReactMethod
  fun shareAttachment(uri: String, promise: Promise) =
    run(promise, attachmentExecutor) {
      val file = attachments.fileFor(uri) ?: fail(Failure.INVALIDINPUT)
      val activity = context.currentActivity ?: fail(Failure.INTERACTIONNOTALLOWED)
      val content = FileProvider.getUriForFile(context, "${context.packageName}.concordattachments", file)
      val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension)
      val send =
        Intent(Intent.ACTION_SEND)
          .setType(type ?: "application/octet-stream")
          .putExtra(Intent.EXTRA_STREAM, content)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      send.clipData = ClipData.newRawUri(null, content)
      activity.runOnUiThread { activity.startActivity(Intent.createChooser(send, null)) }
      null
    }

  @ReactMethod
  fun saveAttachment(uri: String, promise: Promise) {
    val file =
      attachments.fileFor(uri)
        ?: return promise.reject("E_CONCORD_CRYPTO_INVALIDINPUT", "Crypto operation failed")
    val activity =
      context.currentActivity
        ?: return promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
    val pick =
      Intent(Intent.ACTION_CREATE_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE)
        .setType(MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension) ?: "application/octet-stream")
        .putExtra(Intent.EXTRA_TITLE, "Concord attachment.${file.extension}")
    activity.runOnUiThread {
      if (saving != null) return@runOnUiThread promise.resolve(false)
      saving = file to promise
      try {
        activity.startActivityForResult(pick, SAVE_REQUEST)
      } catch (_: ActivityNotFoundException) {
        saving = null
        promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
      }
    }
  }

  @ReactMethod fun randomId(promise: Promise) = promise.resolve(UUID.randomUUID().toString())

  private fun authenticate(cipher: Cipher, title: String): Cipher {
    val activity = context.currentActivity as? FragmentActivity ?: fail(Failure.INTERACTIONNOTALLOWED)
    val result = CompletableFuture<Cipher>()
    var prompt: BiometricPrompt? = null
    activity.runOnUiThread {
      if (activity.isFinishing || activity.supportFragmentManager.isStateSaved) {
        result.completeExceptionally(ConcordCryptoException(Failure.INTERACTIONNOTALLOWED))
        return@runOnUiThread
      }
      val callback =
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(outcome: BiometricPrompt.AuthenticationResult) {
            val unlocked = outcome.cryptoObject?.cipher
            if (unlocked != null) result.complete(unlocked)
            else result.completeExceptionally(ConcordCryptoException(Failure.AUTHENTICATIONFAILED))
          }

          override fun onAuthenticationError(code: Int, message: CharSequence) {
            val cancelled =
              code == BiometricPrompt.ERROR_USER_CANCELED ||
                code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                code == BiometricPrompt.ERROR_CANCELED
            result.completeExceptionally(
              ConcordCryptoException(if (cancelled) Failure.USERCANCELLED else Failure.AUTHENTICATIONFAILED))
          }
        }
      val info =
        BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setNegativeButtonText("Cancel")
          .setAllowedAuthenticators(BIOMETRIC_STRONG)
          .build()
      try {
        prompt =
          BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback).apply {
            authenticate(info, BiometricPrompt.CryptoObject(cipher))
          }
      } catch (_: Exception) {
        result.completeExceptionally(ConcordCryptoException(Failure.INTERACTIONNOTALLOWED))
      }
    }
    return try {
      result.get(PROMPT_TIMEOUT_MINUTES, TimeUnit.MINUTES)
    } catch (_: TimeoutException) {
      activity.runOnUiThread { prompt?.cancelAuthentication() }
      throw ConcordCryptoException(Failure.INTERACTIONNOTALLOWED)
    } catch (e: ExecutionException) {
      throw e.cause as? ConcordCryptoException ?: ConcordCryptoException(Failure.AUTHENTICATIONFAILED)
    }
  }

  @ReactMethod
  fun sha384Base64(dataBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.sha384Base64(dataBase64) }

  @ReactMethod
  fun sha512Base64(dataBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.sha512Base64(dataBase64) }

  @ReactMethod
  fun validateRsa4096EkSpki(spkiBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.validateRsa4096EkSpki(spkiBase64) }

  @ReactMethod
  fun p384TlsPin(pointBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.p384TlsPin(pointBase64) }

  @ReactMethod
  fun verifyP384Signature(pointBase64: String, messageBase64: String, signatureBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.verifyP384Signature(pointBase64, messageBase64, signatureBase64) }

  @ReactMethod
  fun signRsaPssSha256(privateKeyHandle: String, messageBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.signRsaPssSha256(privateKeyHandle, messageBase64) }

  @ReactMethod
  fun verifyRsaPssSha256(spkiBase64: String, messageBase64: String, signatureBase64: String, promise: Promise) =
    run(promise, authorityExecutor) { service.verifyRsaPssSha256(spkiBase64, messageBase64, signatureBase64) }

  @ReactMethod
  fun generateAuthorityDkxKeyPair(promise: Promise) =
    run(promise, authorityExecutor) {
      val map = service.generateAuthorityDkxKeyPair()
      Arguments.createMap().apply {
        putString("privateKeyHandle", map["privateKeyHandle"])
        putString("publicKeyBase64", map["publicKeyBase64"])
      }
    }

  @ReactMethod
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
    promise: Promise,
  ) = run(promise, authorityExecutor) {
    val map =
      service.openDeviceWrap(
        dkxPrivateKeyHandle,
        realmId,
        accountId,
        recipientDeviceId,
        deviceEntryDigestBase64,
        epkBase64,
        nonceBase64,
        ciphertextBase64,
        expectRoot,
        expectedRootPointBase64,
        expectedEkSpkiBase64,
      )
    Arguments.createMap().apply {
      putString("ekPrivateKeyHandle", map["ekPrivateKeyHandle"])
      val rh = map["rootPrivateKeyHandle"]
      if (rh != null) putString("rootPrivateKeyHandle", rh) else putNull("rootPrivateKeyHandle")
    }
  }

  @ReactMethod
  fun sealDeviceWrap(
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    recipientDkxBase64: String,
    deviceEntryDigestBase64: String,
    ekPrivateKeyHandle: String,
    rootPrivateKeyHandle: String?,
    promise: Promise,
  ) = run(promise, authorityExecutor) {
    val map =
      service.sealDeviceWrap(
        realmId,
        accountId,
        recipientDeviceId,
        recipientDkxBase64,
        deviceEntryDigestBase64,
        ekPrivateKeyHandle,
        rootPrivateKeyHandle,
      )
    Arguments.createMap().apply {
      putString("epkBase64", map["epkBase64"])
      putString("nonceBase64", map["nonceBase64"])
      putString("ciphertextBase64", map["ciphertextBase64"])
    }
  }

  @ReactMethod
  fun loadAuthorityHead(realmId: String, accountId: String, promise: Promise) =
    run(promise, authorityExecutor) {
      val head = authorityStore.loadHead(realmId, accountId) ?: return@run null
      Arguments.createMap().apply {
        putString("chainHeadBase64", head.chainHeadBase64)
        if (head.deviceHeadBase64 != null) putString("deviceHeadBase64", head.deviceHeadBase64)
        else putNull("deviceHeadBase64")
        putBoolean("everEnrolled", head.everEnrolled)
        putString("pinBase64", head.pinBase64)
        putString("acceptedPinBase64", head.acceptedPinBase64)
      }
    }

  @ReactMethod
  fun saveAuthorityHead(
    realmId: String,
    accountId: String,
    chainHeadBase64: String,
    deviceHeadBase64: String?,
    everEnrolled: Boolean,
    pinBase64: String,
    acceptedPinBase64: String,
    promise: Promise,
  ) = run(promise, authorityExecutor) {
    authorityStore.saveHead(
      realmId,
      accountId,
      chainHeadBase64,
      deviceHeadBase64,
      everEnrolled,
      pinBase64,
      acceptedPinBase64,
    )
    null
  }

  @ReactMethod
  fun loadRealmHighWater(realmId: String, promise: Promise) =
    run(promise, authorityExecutor) {
      val hw = authorityStore.loadHighWater(realmId) ?: return@run null
      Arguments.createMap().apply {
        putDouble("gen", hw.gen.toDouble())
        putDouble("serial", hw.serial.toDouble())
        putDouble("minValid", hw.minValid.toDouble())
      }
    }

  @ReactMethod
  fun saveRealmHighWater(realmId: String, gen: Double, serial: Double, minValid: Double, promise: Promise) =
    run(promise, authorityExecutor) {
      val g = ConcordNonmediaV1.exactInt(gen) ?: fail(Failure.INVALIDINPUT)
      val s = ConcordNonmediaV1.exactInt(serial) ?: fail(Failure.INVALIDINPUT)
      val m = ConcordNonmediaV1.exactInt(minValid) ?: fail(Failure.INVALIDINPUT)
      if (g < 0L || s < 0L || m < 0L) fail(Failure.INVALIDINPUT)
      authorityStore.saveHighWater(realmId, g, s, m)
      null
    }

  @ReactMethod
  fun clearAllAuthorityState(promise: Promise) =
    run(promise, authorityExecutor) {
      authorityStore.clearAll()
      null
    }

  @ReactMethod
  fun getSecurityPrefs(promise: Promise) {
    promise.resolve(
      Arguments.createMap().apply {
        putBoolean("appLockEnabled", securityPrefs.getBoolean("app_lock_enabled", false))
        putInt("inactivityTimeoutSec", securityPrefs.getInt("inactivity_timeout_sec", 300))
        putBoolean("privacyScreenEnabled", securityPrefs.getBoolean("privacy_screen_enabled", true))
      },
    )
  }

  @ReactMethod
  fun setSecurityPrefs(
    appLockEnabled: Boolean,
    inactivityTimeoutSec: Double,
    privacyScreenEnabled: Boolean,
    promise: Promise,
  ) {
    val timeout = inactivityTimeoutSec.toInt()
    if (!inactivityTimeoutSec.isFinite() || timeout.toDouble() != inactivityTimeoutSec || timeout < 0 || timeout > 86_400) {
      promise.reject("E_CONCORD_CRYPTO_INVALIDINPUT", "Crypto operation failed")
      return
    }
    securityPrefs.edit()
      .putBoolean("app_lock_enabled", appLockEnabled)
      .putInt("inactivity_timeout_sec", timeout)
      .putBoolean("privacy_screen_enabled", privacyScreenEnabled)
      .apply()
    val activity = context.currentActivity
    if (activity != null) {
      UiThreadUtil.runOnUiThread {
        if (privacyScreenEnabled) {
          activity.window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE,
          )
        } else {
          activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          activity.setRecentsScreenshotEnabled(!privacyScreenEnabled)
        }
      }
    }
    promise.resolve(null)
  }

  @ReactMethod
  fun authenticateAppLock(reason: String, promise: Promise) {
    val activity = context.currentActivity as? FragmentActivity
    if (activity == null || activity.isFinishing || activity.supportFragmentManager.isStateSaved) {
      promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
      return
    }
    val authenticators =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL
      else BIOMETRIC_STRONG
    val status = BiometricManager.from(context).canAuthenticate(authenticators)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && status != BiometricManager.BIOMETRIC_SUCCESS) {
      promise.reject("E_CONCORD_CRYPTO_NOBIOMETRICS", "Crypto operation failed")
      return
    }
    val settled = java.util.concurrent.atomic.AtomicBoolean(false)
    activity.runOnUiThread {
      if (activity.isFinishing || activity.isDestroyed || activity.supportFragmentManager.isStateSaved) {
        if (settled.compareAndSet(false, true)) {
          promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
        }
        return@runOnUiThread
      }
      val callback =
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(authResult: BiometricPrompt.AuthenticationResult) {
            if (settled.compareAndSet(false, true)) promise.resolve(null)
          }

          override fun onAuthenticationError(code: Int, message: CharSequence) {
            if (!settled.compareAndSet(false, true)) return
            val cancelled =
              code == BiometricPrompt.ERROR_USER_CANCELED ||
                code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                code == BiometricPrompt.ERROR_CANCELED
            val errCode = if (cancelled) "USERCANCELLED" else "AUTHENTICATIONFAILED"
            promise.reject("E_CONCORD_CRYPTO_$errCode", "Crypto operation failed")
          }
        }
      val builder = BiometricPrompt.PromptInfo.Builder().setTitle(reason)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        builder.setAllowedAuthenticators(authenticators)
      } else {
        @Suppress("DEPRECATION")
        builder.setDeviceCredentialAllowed(true)
      }
      try {
        BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
          .authenticate(builder.build())
      } catch (_: Exception) {
        if (settled.compareAndSet(false, true)) {
          promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
        }
      }
    }
  }

  @ReactMethod
  fun copyToClipboard(text: String, sensitive: Boolean, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        if (clipboard == null) {
          promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
          return@runOnUiThread
        }
        val clip = ClipData.newPlainText("Concord message", text)
        if (sensitive) {
          val extras =
            PersistableBundle().apply {
              val key =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                  ClipDescription.EXTRA_IS_SENSITIVE
                } else {
                  "android.content.extra.IS_SENSITIVE"
                }
              putBoolean(key, true)
            }
          clip.description.extras = extras
        }
        clipboard.setPrimaryClip(clip)
        promise.resolve(null)
      } catch (_: Exception) {
        promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
      }
    }
  }

  @ReactMethod
  fun pickAttachment(mode: String, promise: Promise) {
    val activity =
      context.currentActivity
        ?: return promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
    val pick =
      Intent(Intent.ACTION_OPEN_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE)
        .setType("*/*")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    if (mode == "media") {
      pick.putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
    }
    activity.runOnUiThread {
      if (activity.isFinishing || activity.isDestroyed) {
        promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
        return@runOnUiThread
      }
      if (picking != null) return@runOnUiThread promise.resolve(null)
      picking = promise
      try {
        activity.startActivityForResult(pick, PICK_REQUEST)
      } catch (_: Exception) {
        picking = null
        promise.reject("E_CONCORD_CRYPTO_INTERACTIONNOTALLOWED", "Crypto operation failed")
      }
    }
  }

  @ReactMethod
  fun sampleImagePixels(uri: String, headers: ReadableMap?, promise: Promise) {
    previewExecutor.execute {
      try {
        promise.resolve(ConcordLinkPreviewHelper.sampleImagePixels(uri, headers))
      } catch (_: Exception) {
        promise.resolve(null)
      } catch (_: OutOfMemoryError) {
        promise.resolve(null)
      }
    }
  }

  @ReactMethod
  fun fetchLinkPreviewHop(url: String, headers: ReadableMap?, maxBytes: Double, promise: Promise) {
    previewExecutor.execute {
      try {
        promise.resolve(ConcordLinkPreviewHelper.fetchLinkPreviewHop(url, headers, maxBytes))
      } catch (e: LinkPreviewException) {
        promise.reject(e.code, "Link preview request failed")
      } catch (_: Exception) {
        promise.reject("E_CONCORD_PREVIEW_NETWORK_ERROR", "Link preview request failed")
      }
    }
  }

  private companion object {
    const val PROMPT_TIMEOUT_MINUTES = 5L
    const val SAVE_REQUEST = 0x5A7E
    const val PICK_REQUEST = 0x4816
  }
}

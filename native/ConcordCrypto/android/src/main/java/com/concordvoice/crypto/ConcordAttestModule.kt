package com.concordvoice.crypto

import android.content.pm.PackageManager
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.security.MessageDigest
import java.util.Base64

/**
 * Android Play Integrity attestation bridge mirroring iOS ConcordAttestModule.swift.
 *
 * Uses reflection for Play Integrity so this module adds zero proprietary Gradle/lockfile
 * dependencies. On de-Googled, unconfigured, or self-hosted devices it reports
 * `supported: false` with a stable `reason` so the app never hard-blocks users.
 */
class ConcordAttestModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName(): String = "ConcordAttestModule"

  companion object {
    const val META_PROJECT_NUMBER = "com.concordvoice.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER"
    private const val PLAY_STORE_PACKAGE = "com.android.vending"
    private const val INTEGRITY_FACTORY_CLASS =
      "com.google.android.play.core.integrity.IntegrityManagerFactory"
    private const val INTEGRITY_REQUEST_CLASS =
      "com.google.android.play.core.integrity.IntegrityTokenRequest"

    /**
     * base64UrlNoPad(SHA-256("concord-playintegrity-v1" || 0x00 || challenge || 0x00 || version)).
     * Stops a proxy from claiming an unrevoked Android version.
     */
    fun computeRequestHash(challengeBase64: String, version: String): String {
      val challenge =
        if (challengeBase64.isEmpty()) {
          throw IllegalArgumentException("Empty challenge")
        } else {
          val decoded = Base64.getDecoder().decode(challengeBase64)
          if (decoded.isEmpty() || Base64.getEncoder().encodeToString(decoded) != challengeBase64) {
            throw IllegalArgumentException("Invalid challenge base64")
          }
          decoded
        }
      val digest = MessageDigest.getInstance("SHA-256")
      digest.update("concord-playintegrity-v1".toByteArray(Charsets.UTF_8))
      digest.update(0)
      digest.update(challenge)
      digest.update(0)
      digest.update(version.toByteArray(Charsets.UTF_8))
      return Base64.getUrlEncoder().withoutPadding().encodeToString(digest.digest())
    }

    fun capabilityReason(
      hasPlayStore: Boolean,
      projectNumber: Long?,
      sdkLinked: Boolean,
    ): String =
      when {
        !hasPlayStore -> "play_services_unavailable"
        projectNumber == null || projectNumber <= 0L -> "unconfigured"
        !sdkLinked -> "sdk_not_linked"
        else -> "supported"
      }
  }

  private fun appVersion(): String =
    runCatching {
      val pm = context.packageManager
      val info =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
        } else {
          @Suppress("DEPRECATION")
          pm.getPackageInfo(context.packageName, 0)
        }
      val code =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
        else {
          @Suppress("DEPRECATION")
          info.versionCode.toLong()
        }
      "${info.versionName ?: "0"}($code)"
    }.getOrDefault("0(0)")

  private fun hasPlayStore(): Boolean =
    runCatching {
      val pm = context.packageManager
      val info =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          pm.getApplicationInfo(PLAY_STORE_PACKAGE, PackageManager.ApplicationInfoFlags.of(0))
        } else {
          @Suppress("DEPRECATION")
          pm.getApplicationInfo(PLAY_STORE_PACKAGE, 0)
        }
      info.enabled
    }.getOrDefault(false)

  private fun configuredProjectNumber(): Long? =
    runCatching {
      val pm = context.packageManager
      val appInfo =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          pm.getApplicationInfo(
            context.packageName,
            PackageManager.ApplicationInfoFlags.of(PackageManager.GET_META_DATA.toLong()),
          )
        } else {
          @Suppress("DEPRECATION")
          pm.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
        }
      val raw = appInfo.metaData?.getString(META_PROJECT_NUMBER)?.trim()
      raw?.toLongOrNull()?.takeIf { it > 0L }
    }.getOrNull()

  private fun isSdkLinked(): Boolean =
    runCatching {
      Class.forName(INTEGRITY_FACTORY_CLASS)
      true
    }.getOrDefault(false)

  @ReactMethod
  fun info(promise: Promise) {
    val reason = capabilityReason(hasPlayStore(), configuredProjectNumber(), isSdkLinked())
    promise.resolve(
      Arguments.createMap().apply {
        putBoolean("supported", reason == "supported")
        putString("platform", "android")
        putString("version", appVersion())
        putNull("keyId")
        putString("reason", reason)
      },
    )
  }

  @ReactMethod
  fun requestIntegrityToken(challengeBase64: String, cloudProjectNumber: String?, promise: Promise) {
    val projectNum =
      cloudProjectNumber?.trim()?.toLongOrNull()?.takeIf { it > 0L }
        ?: configuredProjectNumber()
    if (!hasPlayStore() || projectNum == null || !isSdkLinked()) {
      promise.reject("E_CONCORD_ATTEST_UNSUPPORTED", "Play Integrity unavailable")
      return
    }
    val requestHash =
      try {
        computeRequestHash(challengeBase64, appVersion())
      } catch (_: Exception) {
        promise.reject("E_CONCORD_ATTEST_INVALIDINPUT", "Invalid attestation challenge")
        return
      }
    try {
      val factoryClass = Class.forName(INTEGRITY_FACTORY_CLASS)
      val manager = factoryClass.getMethod("create", android.content.Context::class.java).invoke(null, context)
      val requestClass = Class.forName(INTEGRITY_REQUEST_CLASS)
      val builder = requestClass.getMethod("builder").invoke(null)
      val builderClass = builder.javaClass
      builderClass.getMethod("setNonce", String::class.java).invoke(builder, requestHash)
      builderClass.getMethod("setCloudProjectNumber", Long::class.javaPrimitiveType).invoke(builder, projectNum)
      val request = builderClass.getMethod("build").invoke(builder)
      val task = manager.javaClass.getMethod("requestIntegrityToken", requestClass).invoke(manager, request)
      val listenerClass = Class.forName("com.google.android.gms.tasks.OnSuccessListener")
      val failureClass = Class.forName("com.google.android.gms.tasks.OnFailureListener")
      val successProxy =
        java.lang.reflect.Proxy.newProxyInstance(
          listenerClass.classLoader,
          arrayOf(listenerClass),
        ) { proxy, method, args ->
          when (method.name) {
            "onSuccess" -> {
              val response = args?.firstOrNull()
              val token = response?.javaClass?.getMethod("token")?.invoke(response) as? String
              if (token.isNullOrEmpty()) {
                promise.reject("E_CONCORD_ATTEST_FAILED", "Play Integrity failed")
              } else {
                promise.resolve(token)
              }
              null
            }
            "equals" -> args?.getOrNull(0) === proxy
            "hashCode" -> System.identityHashCode(proxy)
            "toString" -> "ConcordAttestOnSuccessProxy"
            else -> null
          }
        }
      val failureProxy =
        java.lang.reflect.Proxy.newProxyInstance(
          failureClass.classLoader,
          arrayOf(failureClass),
        ) { proxy, method, args ->
          when (method.name) {
            "onFailure" -> {
              promise.reject("E_CONCORD_ATTEST_FAILED", "Play Integrity failed")
              null
            }
            "equals" -> args?.getOrNull(0) === proxy
            "hashCode" -> System.identityHashCode(proxy)
            "toString" -> "ConcordAttestOnFailureProxy"
            else -> null
          }
        }
      task.javaClass.getMethod("addOnSuccessListener", listenerClass).invoke(task, successProxy)
      task.javaClass.getMethod("addOnFailureListener", failureClass).invoke(task, failureProxy)
    } catch (_: Exception) {
      promise.reject("E_CONCORD_ATTEST_FAILED", "Play Integrity failed")
    }
  }

  @ReactMethod
  fun generateKey(promise: Promise) {
    promise.reject("E_CONCORD_ATTEST_UNSUPPORTED", "Not supported on Android")
  }

  @ReactMethod
  fun forgetKey(promise: Promise) {
    promise.reject("E_CONCORD_ATTEST_UNSUPPORTED", "Not supported on Android")
  }

  @ReactMethod
  fun attestKey(keyId: String, challengeBase64: String, promise: Promise) {
    promise.reject("E_CONCORD_ATTEST_UNSUPPORTED", "Not supported on Android")
  }

  @ReactMethod
  fun generateAssertion(keyId: String, challengeBase64: String, promise: Promise) {
    promise.reject("E_CONCORD_ATTEST_UNSUPPORTED", "Not supported on Android")
  }
}

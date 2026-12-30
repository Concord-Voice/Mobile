package com.concordvoice.crypto

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.WritableMap
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection

internal class LinkPreviewException(val code: String) : Exception(code)

internal object ConcordEgressPolicy {
  private val IPV4_DOTTED = Regex("""^\d{1,3}(?:\.\d{1,3}){3}$""")
  private val IPV4_INT = Regex("""^(?:0x[0-9a-fA-F]+|0[0-7]+|\d+)$""")

  fun isIpLiteralHost(hostname: String): Boolean {
    if (hostname.isEmpty()) return false
    if (hostname.startsWith("[") && hostname.endsWith("]")) return true
    if (hostname.contains(":")) return true
    val bare = if (hostname.endsWith(".")) hostname.dropLast(1) else hostname
    return IPV4_DOTTED.matches(bare) || IPV4_INT.matches(bare)
  }

  private fun matchPrefix(bytes: ByteArray, prefix: IntArray, bits: Int): Boolean {
    val fullBytes = bits / 8
    val remBits = bits % 8
    for (i in 0 until fullBytes) {
      if ((bytes[i].toInt() and 0xFF) != prefix[i]) return false
    }
    if (remBits > 0) {
      val mask = (0xFF shl (8 - remBits)) and 0xFF
      if ((bytes[fullBytes].toInt() and mask) != (prefix[fullBytes] and mask)) return false
    }
    return true
  }

  fun isPublicAddress(addr: InetAddress): Boolean {
    val bytes = addr.address
    if (addr is Inet4Address && bytes.size == 4) {
      return isPublicIPv4(bytes)
    }
    if (addr is Inet6Address && bytes.size == 16) {
      // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d)
      if (matchPrefix(bytes, intArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF), 96)) {
        return isPublicIPv4(bytes.copyOfRange(12, 16))
      }
      // IPv6-only mobile networks reach IPv4 hosts through this NAT64 prefix, so judge the
      // IPv4 address inside it.
      if (matchPrefix(bytes, intArrayOf(0x00, 0x64, 0xFF, 0x9B, 0, 0, 0, 0, 0, 0, 0, 0), 96)) {
        return isPublicIPv4(bytes.copyOfRange(12, 16))
      }
      // Everything routable is in 2000::/3. That leaves out loopback, link-local, private and
      // multicast addresses. The ranges below are special uses inside it.
      if (!matchPrefix(bytes, intArrayOf(0x20), 3)) return false
      if (matchPrefix(bytes, intArrayOf(0x20, 0x01, 0x00), 23)) return false
      if (matchPrefix(bytes, intArrayOf(0x20, 0x01, 0x0D, 0xB8), 32)) return false
      if (matchPrefix(bytes, intArrayOf(0x20, 0x02), 16)) return false
      if (matchPrefix(bytes, intArrayOf(0x3F, 0xFF, 0), 20)) return false
      return true
    }
    return false
  }

  private fun isPublicIPv4(b: ByteArray): Boolean {
    if (matchPrefix(b, intArrayOf(169, 254), 16)) return false
    if (matchPrefix(b, intArrayOf(0), 8)) return false
    if (matchPrefix(b, intArrayOf(224), 4)) return false
    if (matchPrefix(b, intArrayOf(255, 255, 255, 255), 32)) return false
    if (matchPrefix(b, intArrayOf(192, 0, 0), 24)) return false
    if (matchPrefix(b, intArrayOf(192, 0, 2), 24)) return false
    if (matchPrefix(b, intArrayOf(192, 88, 99), 24)) return false
    if (matchPrefix(b, intArrayOf(198, 18), 15)) return false
    if (matchPrefix(b, intArrayOf(198, 51, 100), 24)) return false
    if (matchPrefix(b, intArrayOf(203, 0, 113), 24)) return false
    if (matchPrefix(b, intArrayOf(240), 4)) return false
    if (matchPrefix(b, intArrayOf(127), 8)) return false
    if (matchPrefix(b, intArrayOf(10), 8)) return false
    if (matchPrefix(b, intArrayOf(172, 16), 12)) return false
    if (matchPrefix(b, intArrayOf(192, 168), 16)) return false
    if (matchPrefix(b, intArrayOf(100, 64), 10)) return false
    return true
  }

  fun verifyHostPublic(host: String) {
    val addrs =
      try {
        InetAddress.getAllByName(host)
      } catch (_: Exception) {
        throw LinkPreviewException("E_CONCORD_PREVIEW_NETWORK_ERROR")
      }
    if (addrs.isEmpty()) {
      throw LinkPreviewException("E_CONCORD_PREVIEW_BLOCKED_ADDRESS")
    }
    for (addr in addrs) {
      if (!isPublicAddress(addr)) {
        throw LinkPreviewException("E_CONCORD_PREVIEW_BLOCKED_ADDRESS")
      }
    }
  }
}

internal object ConcordLinkPreviewHelper {
  private const val MAX_IMAGE_BYTES = 2 * 1024 * 1024
  /** Larger images are refused, both for sampling and as preview thumbnails. */
  private const val MAX_IMAGE_PIXELS = 4096L * 4096L
  private const val SAMPLE_SIZE = 32
  private const val MAX_REQUEST_SECONDS = 10L
  private val watchdog = Executors.newSingleThreadScheduledExecutor()
  private val ALLOWED_DATA_MIMES =
    setOf("image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif")

  private fun headersToMap(headers: ReadableMap?): Map<String, String> {
    if (headers == null) return emptyMap()
    val out = LinkedHashMap<String, String>()
    val iter = headers.keySetIterator()
    while (iter.hasNextKey()) {
      val k = iter.nextKey()
      if (headers.getType(k) == ReadableType.String) {
        val v = headers.getString(k) ?: continue
        if (k.isNotEmpty() && !v.contains('\r') && !v.contains('\n')) {
          out[k] = v
        }
      }
    }
    return out
  }

  private fun readBounded(stream: java.io.InputStream?, maxBytes: Int): Pair<ByteArray, Boolean> {
    if (stream == null) return Pair(ByteArray(0), false)
    val out = ByteArrayOutputStream()
    val buf = ByteArray(8192)
    var total = 0
    var truncated = false
    stream.use { input ->
      while (true) {
        val n = input.read(buf)
        if (n <= 0) break
        if (total + n > maxBytes) {
          val remain = maxBytes - total
          if (remain > 0) {
            out.write(buf, 0, remain)
          }
          truncated = true
          break
        }
        out.write(buf, 0, n)
        total += n
      }
    }
    return Pair(out.toByteArray(), truncated)
  }

  private fun fetchSingleHop(
    urlString: String,
    headers: Map<String, String>,
    maxBytes: Int,
  ): Triple<Int, String?, Pair<String, Pair<ByteArray, Boolean>>> {
    val conn = (URL(urlString).openConnection() as HttpsURLConnection)
    // readTimeout only bounds one read, so slowly dripped headers or body need a total limit.
    val expired = AtomicBoolean(false)
    val deadline =
      watchdog.schedule(
        {
          expired.set(true)
          conn.disconnect()
        },
        MAX_REQUEST_SECONDS,
        TimeUnit.SECONDS,
      )
    try {
      conn.instanceFollowRedirects = false
      conn.useCaches = false
      conn.connectTimeout = 5000
      conn.readTimeout = 5000
      conn.requestMethod = "GET"
      for ((k, v) in headers) {
        conn.setRequestProperty(k, v)
      }
      val status = conn.responseCode
      val location = conn.getHeaderField("Location")
      val contentType = conn.getHeaderField("Content-Type") ?: ""
      val stream = if (status in 200..299) conn.inputStream else conn.errorStream
      val body = readBounded(stream, maxBytes)
      return Triple(status, location, Pair(contentType, body))
    } catch (e: IOException) {
      throw if (expired.get()) SocketTimeoutException() else e
    } finally {
      deadline.cancel(false)
      conn.disconnect()
    }
  }

  private fun decodeDataUri(uri: String): ByteArray? {
    if (!uri.startsWith("data:")) return null
    val comma = uri.indexOf(',')
    if (comma < 0) return null
    val meta = uri.substring(5, comma).lowercase()
    if (!meta.endsWith(";base64")) return null
    val mime = meta.removeSuffix(";base64").trim()
    if (mime !in ALLOWED_DATA_MIMES) return null
    val payload = uri.substring(comma + 1)
    if (payload.length > (MAX_IMAGE_BYTES * 4) / 3 + 16) return null
    val bytes =
      try {
        Base64.decode(payload, Base64.DEFAULT)
      } catch (_: Exception) {
        return null
      }
    return if (bytes.size <= MAX_IMAGE_BYTES) bytes else null
  }

  /** A 32x32 downscale as straight (not premultiplied) RGBA bytes, row by row. */
  private fun sampleImageBytes(bytes: ByteArray): ByteArray? {
    if (bytes.isEmpty() || bytes.size > MAX_IMAGE_BYTES) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    if (bounds.outWidth.toLong() * bounds.outHeight > MAX_IMAGE_PIXELS) return null
    val options =
      BitmapFactory.Options().apply {
        inSampleSize = maxOf(1, minOf(bounds.outWidth, bounds.outHeight) / (SAMPLE_SIZE * 2))
      }
    val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
    // Returns `raw` itself when the image is already 32x32.
    val scaled = Bitmap.createScaledBitmap(raw, SAMPLE_SIZE, SAMPLE_SIZE, true)
    if (scaled !== raw) raw.recycle()
    val pixels = IntArray(SAMPLE_SIZE * SAMPLE_SIZE)
    scaled.getPixels(pixels, 0, SAMPLE_SIZE, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
    scaled.recycle()
    val out = ByteArray(pixels.size * 4)
    pixels.forEachIndexed { i, argb ->
      out[i * 4] = (argb ushr 16).toByte()
      out[i * 4 + 1] = (argb ushr 8).toByte()
      out[i * 4 + 2] = argb.toByte()
      out[i * 4 + 3] = (argb ushr 24).toByte()
    }
    return out
  }

  fun sampleImagePixels(uri: String, headers: ReadableMap?): String? {
    val bytes =
      if (uri.startsWith("data:")) {
        decodeDataUri(uri) ?: return null
      } else {
        val parsed = try { URI(uri) } catch (_: Exception) { return null }
        if (parsed.scheme?.lowercase() != "https" || parsed.host.isNullOrEmpty()) return null
        val (status, _, pair) =
          try {
            fetchSingleHop(uri, headersToMap(headers), MAX_IMAGE_BYTES)
          } catch (_: Exception) {
            return null
          }
        if (status !in 200..299 || pair.second.second) return null
        pair.second.first
      }
    return sampleImageBytes(bytes)?.let { Base64.encodeToString(it, Base64.NO_WRAP) }
  }

  fun fetchLinkPreviewHop(rawUrl: String, headers: ReadableMap?, maxBytes: Double): WritableMap {
    if (rawUrl.isEmpty() || rawUrl.length > 2048) {
      throw LinkPreviewException("E_CONCORD_PREVIEW_INVALID_URL")
    }
    val parsed =
      try {
        URI(rawUrl)
      } catch (_: Exception) {
        throw LinkPreviewException("E_CONCORD_PREVIEW_INVALID_URL")
      }
    if (parsed.scheme?.lowercase() != "https") {
      throw LinkPreviewException("E_CONCORD_PREVIEW_UNSUPPORTED_SCHEME")
    }
    if (!parsed.userInfo.isNullOrEmpty()) {
      throw LinkPreviewException("E_CONCORD_PREVIEW_INVALID_URL")
    }
    if (parsed.port != -1 && parsed.port != 443) {
      throw LinkPreviewException("E_CONCORD_PREVIEW_UNSUPPORTED_SCHEME")
    }
    val host = parsed.host ?: throw LinkPreviewException("E_CONCORD_PREVIEW_INVALID_URL")
    if (ConcordEgressPolicy.isIpLiteralHost(host)) {
      throw LinkPreviewException("E_CONCORD_PREVIEW_BLOCKED_ADDRESS")
    }
    // The connection resolves the name again. A changed answer can still get a TLS hello to a
    // private address, but it has to present a certificate for this public name before the
    // request is sent.
    ConcordEgressPolicy.verifyHostPublic(host)

    val capped =
      if (maxBytes.isFinite() && maxBytes > 0.0) {
        maxBytes.toInt().coerceIn(1, 12 * 1024 * 1024)
      } else {
        256 * 1024
      }
    val (status, location, rest) =
      try {
        fetchSingleHop(rawUrl, headersToMap(headers), capped)
      } catch (e: SocketTimeoutException) {
        throw LinkPreviewException("E_CONCORD_PREVIEW_TIMEOUT")
      } catch (_: Exception) {
        throw LinkPreviewException("E_CONCORD_PREVIEW_NETWORK_ERROR")
      }
    val (contentType, bodyPair) = rest
    return Arguments.createMap().apply {
      putInt("status", status)
      if (location != null) putString("location", location) else putNull("location")
      putString("contentType", contentType)
      putString("bodyBase64", Base64.encodeToString(bodyPair.first, Base64.NO_WRAP))
      putBoolean("truncated", bodyPair.second)
    }
  }
}

package com.concordvoice.crypto

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.MalformedURLException
import java.net.URL
import java.net.URLConnection
import java.security.GeneralSecurityException
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal fun byteCap(value: Double, min: Long): Long {
  if (value % 1.0 != 0.0 || value < min || value >= Long.MAX_VALUE.toDouble()) fail(Failure.INVALIDINPUT)
  return value.toLong()
}

/**
 * Desktop attachment files, matching client/desktop/src/renderer/utils/crypto/
 * attachmentChunkedCrypto.ts (v2, v3, dormant v4) and attachmentCrypto.ts (legacy single-shot
 * blobs), and iOS ConcordAttachment byte for byte. Streams one chunk in memory at a time.
 */
object ConcordAttachment {
  const val HEADER_LENGTH = 28
  const val CHUNK_OVERHEAD = 28
  const val CHUNK_SIZE = 8_388_608L
  const val MAX_CHUNKS = 10_000L
  const val MAX_LEGACY_BYTES = 32L * 1024 * 1024

  class Header(val version: Int, val flags: Int, val chunkSize: Long, val totalChunks: Long, val nonce: ByteArray)

  sealed interface Kind {
    object Legacy : Kind

    object Unsupported : Kind

    class Chunked(val header: Header) : Kind
  }

  /** v3/v4 chunk 0 gives up the header's 28 bytes; that is the whole difference from v2. */
  fun budget(version: Int, chunkSize: Long, index: Long): Long =
    chunkSize - if (index == 0L && (version == 3 || version == 4)) HEADER_LENGTH.toLong() else 0L

  fun plaintextOffset(version: Int, chunkSize: Long, index: Long): Long {
    if (index == 0L) return 0L
    return budget(version, chunkSize, 0L) + (index - 1L) * chunkSize
  }

  fun chunkCount(version: Int, chunkSize: Long, plaintext: Long): Long {
    val first = budget(version, chunkSize, 0)
    if (plaintext <= first) return 1
    return 1 + (plaintext - first + chunkSize - 1) / chunkSize
  }

  fun expectedCiphertextLength(version: Int, plaintextBytes: Long): Long {
    if (version != 2 && version != 3) fail(Failure.UNSUPPORTEDFORMAT)
    if (plaintextBytes < 1) fail(Failure.INVALIDINPUT)
    val chunks = chunkCount(version, CHUNK_SIZE, plaintextBytes)
    if (chunks !in 1..MAX_CHUNKS) fail(Failure.TOOLARGE)
    return HEADER_LENGTH + plaintextBytes + chunks * CHUNK_OVERHEAD
  }

  fun makeHeader(version: Int, plaintextBytes: Long): Header {
    if (version != 2 && version != 3) fail(Failure.UNSUPPORTEDFORMAT)
    if (plaintextBytes < 1) fail(Failure.INVALIDINPUT)
    val chunks = chunkCount(version, CHUNK_SIZE, plaintextBytes)
    if (chunks !in 1..MAX_CHUNKS) fail(Failure.TOOLARGE)
    return Header(version, 0, CHUNK_SIZE, chunks, ConcordCrypto.randomBytes(16))
  }

  fun encodeHeader(header: Header): ByteArray =
    byteArrayOf(0x43, 0x56, header.version.toByte(), header.flags.toByte()) +
      be32(header.chunkSize) +
      be32(header.totalChunks) +
      header.nonce

  fun classify(head: ByteArray, total: Long): Kind {
    if (head.size < HEADER_LENGTH || head[0] != 0x43.toByte() || head[1] != 0x56.toByte()) return Kind.Legacy
    val version = head[2].toInt() and 0xff
    val flags = head[3].toInt() and 0xff
    val size = be32(head, 4)
    val chunks = be32(head, 8)
    if (size < 1 || chunks < 1) return Kind.Legacy
    val body = total - HEADER_LENGTH - CHUNK_OVERHEAD * chunks
    if (body < 1) return Kind.Legacy
    val supported = version == 2 || version == 3
    val families = if (supported) listOf(version) else listOf(2, 3)
    if (families.none { chunkCount(it, size, body) == chunks }) return Kind.Legacy
    if (!supported || flags != 0 || size != CHUNK_SIZE) return Kind.Unsupported
    return Kind.Chunked(Header(version, flags, size, chunks, head.copyOfRange(12, HEADER_LENGTH)))
  }

  fun aad(header: Header, index: Long): ByteArray =
    byteArrayOf(0x43, 0x56, 0x41, (0x30 + header.version).toByte(), header.version.toByte(), header.flags.toByte()) +
      header.nonce +
      be32(index) +
      be32(header.totalChunks) +
      be32(header.chunkSize)

  private fun be32(bytes: ByteArray, at: Int): Long =
    (0 until 4).fold(0L) { value, i -> (value shl 8) or (bytes[at + i].toLong() and 0xff) }

  private fun be32(value: Long): ByteArray = ByteArray(4) { i -> (value shr (24 - 8 * i)).toByte() }

  /** Encrypts one chunk from [source] to [partFile] with a fresh 12-byte IV. */
  fun encryptChunk(source: File, partFile: File, header: Header, chunkIndex: Long, key: ByteArray): Long {
    if (key.size != ConcordCrypto.KEY_LENGTH || (header.version != 2 && header.version != 3) || chunkIndex !in 0 until header.totalChunks) {
      fail(Failure.INVALIDINPUT)
    }
    var finished = false
    try {
      RandomAccessFile(source, "r").use { reader ->
        val total = reader.length()
        val start = plaintextOffset(header.version, header.chunkSize, chunkIndex)
        val remaining = total - start
        val take = minOf(remaining, budget(header.version, header.chunkSize, chunkIndex))
        if (start < 0 || take < 1) fail(Failure.INVALIDINPUT)
        val plaintext = ByteArray(take.toInt())
        try {
          reader.seek(start)
          reader.readFully(plaintext)
          val sealed = ConcordCrypto.seal(plaintext, key, aad(header, chunkIndex))
          FileOutputStream(partFile).use { out ->
            var written = 0L
            if (chunkIndex == 0L) {
              val hdr = encodeHeader(header)
              out.write(hdr)
              written += hdr.size
            }
            out.write(sealed)
            written += sealed.size
            finished = true
            return written
          }
        } finally {
          plaintext.fill(0)
        }
      }
    } finally {
      if (!finished) partFile.delete()
    }
  }

  fun decrypt(input: File, output: File, key: ByteArray) {
    if (key.size != ConcordCrypto.KEY_LENGTH) fail(Failure.INVALIDINPUT)
    RandomAccessFile(input, "r").use { reader ->
      val total = reader.length()
      val head = ByteArray(minOf(total, HEADER_LENGTH.toLong()).toInt()).also(reader::readFully)
      val kind = classify(head, total)
      if (kind is Kind.Unsupported) fail(Failure.UNSUPPORTEDFORMAT)
      if (kind is Kind.Legacy && total > MAX_LEGACY_BYTES) fail(Failure.TOOLARGE)
      var finished = false
      try {
        FileOutputStream(output).use { writer ->
          when (kind) {
            is Kind.Chunked -> decryptChunks(reader, writer, kind.header, total, key)
            else -> {
              val blob = ByteArray(total.toInt())
              reader.seek(0)
              reader.readFully(blob)
              if (blob.size < ConcordCrypto.IV_LENGTH + ConcordCrypto.TAG_LENGTH) fail(Failure.AUTHENTICATIONFAILED)
              val plaintext = ConcordCrypto.open(blob, key)
              try {
                writer.write(plaintext)
              } finally {
                plaintext.fill(0)
              }
            }
          }
        }
        finished = true
      } finally {
        if (!finished) output.delete()
      }
    }
  }

  private fun decryptChunks(reader: RandomAccessFile, writer: FileOutputStream, header: Header, total: Long, key: ByteArray) {
    var offset = HEADER_LENGTH.toLong()
    for (index in 0 until header.totalChunks) {
      val sealedLength =
        if (index == header.totalChunks - 1) total - offset - ConcordCrypto.IV_LENGTH
        else budget(header.version, header.chunkSize, index) + ConcordCrypto.TAG_LENGTH
      if (sealedLength < ConcordCrypto.TAG_LENGTH) fail(Failure.AUTHENTICATIONFAILED)
      val iv = ByteArray(ConcordCrypto.IV_LENGTH)
      val sealed = ByteArray(sealedLength.toInt())
      reader.seek(offset)
      reader.readFully(iv)
      reader.readFully(sealed)
      offset += ConcordCrypto.IV_LENGTH + sealedLength
      val plaintext =
        try {
          Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(ConcordCrypto.TAG_LENGTH * 8, iv))
            updateAAD(aad(header, index))
            doFinal(sealed)
          }
        } catch (_: GeneralSecurityException) {
          fail(Failure.AUTHENTICATIONFAILED)
        }
      try {
        writer.write(plaintext)
      } finally {
        plaintext.fill(0)
      }
    }
  }

  /** Dormant ADR-0051 attachment-v4 reader. Strict geometry + canonical attachment-v4 AAD per chunk. */
  fun decryptV4(input: File, output: File, key: ByteArray, baseContext: ConcordNonmediaV1.AttachmentV4Base) {
    if (key.size != ConcordCrypto.KEY_LENGTH) fail(Failure.INVALIDINPUT)
    RandomAccessFile(input, "r").use { reader ->
      val total = reader.length()
      if (total < HEADER_LENGTH) fail(Failure.UNSUPPORTEDFORMAT)
      val head = ByteArray(HEADER_LENGTH).also(reader::readFully)
      if (head[0] != 0x43.toByte() || head[1] != 0x56.toByte() || head[2] != 4.toByte() || head[3] != 0.toByte()) {
        fail(Failure.UNSUPPORTEDFORMAT)
      }
      val size = be32(head, 4)
      val chunks = be32(head, 8)
      if (size != CHUNK_SIZE || chunks !in 1..MAX_CHUNKS) fail(Failure.UNSUPPORTEDFORMAT)
      val body = total - HEADER_LENGTH - CHUNK_OVERHEAD * chunks
      if (body < 1 || chunkCount(4, size, body) != chunks) fail(Failure.UNSUPPORTEDFORMAT)
      val fileNonceB64 = Base64.getEncoder().encodeToString(head.copyOfRange(12, HEADER_LENGTH))
      var finished = false
      try {
        FileOutputStream(output).use { writer ->
          var offset = HEADER_LENGTH.toLong()
          for (index in 0 until chunks) {
            val sealedLength =
              if (index == chunks - 1) total - offset - ConcordCrypto.IV_LENGTH
              else budget(4, size, index) + ConcordCrypto.TAG_LENGTH
            if (sealedLength < ConcordCrypto.TAG_LENGTH) fail(Failure.AUTHENTICATIONFAILED)
            val iv = ByteArray(ConcordCrypto.IV_LENGTH)
            val sealed = ByteArray(sealedLength.toInt())
            reader.seek(offset)
            reader.readFully(iv)
            reader.readFully(sealed)
            offset += ConcordCrypto.IV_LENGTH + sealedLength
            val aadBytes =
              ConcordNonmediaV1.encodeContext(
                "attachment-v4",
                listOf(
                  baseContext.realm,
                  baseContext.scope,
                  baseContext.scopeId,
                  baseContext.fileId,
                  baseContext.uploaderId,
                  baseContext.keyEpoch,
                  fileNonceB64,
                  0L,
                  index,
                  chunks,
                  size,
                ),
              )
            val plaintext =
              try {
                Cipher.getInstance("AES/GCM/NoPadding").run {
                  init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(ConcordCrypto.TAG_LENGTH * 8, iv))
                  updateAAD(aadBytes)
                  doFinal(sealed)
                }
              } catch (_: GeneralSecurityException) {
                fail(Failure.AUTHENTICATIONFAILED)
              }
            try {
              writer.write(plaintext)
            } finally {
              plaintext.fill(0)
            }
          }
        }
        finished = true
      } finally {
        if (!finished) output.delete()
      }
    }
  }
}

/**
 * Attachment files: downloaded ciphertext, decrypted plaintext, and chunked upload staging in one
 * cache folder emptied at sign-out and at every launch. Ciphertext never reaches JavaScript.
 */
class ConcordAttachmentFiles(
  val directory: File,
  private val connect: (URL) -> URLConnection = { it.openConnection() },
) {
  private class PreparedUpload(
    val srcFile: File,
    val partFile: File,
    @Volatile var partId: String?,
    @Volatile var header: ConcordAttachment.Header,
    val plaintextBytes: Long,
    val ciphertextBytes: Long,
  )

  val uploadsDirectory: File
    get() = File(directory, "uploads")

  @Volatile private var running: HttpURLConnection? = null
  @Volatile private var runningUpload: HttpURLConnection? = null
  private val uploads = ConcurrentHashMap<String, PreparedUpload>()

  fun download(url: String, headers: Map<String, String>, maxBytes: Long): Map<String, Any?> {
    val target = validateHttpsUrl(url)
    if (maxBytes < 1) fail(Failure.INVALIDINPUT)
    if (!directory.isDirectory && !directory.mkdirs()) fail(Failure.NETWORK)
    val id = UUID.randomUUID().toString().uppercase()
    val file = File(directory, "$id.enc")
    var finished = false
    val connection =
      try {
        connect(target) as? HttpURLConnection ?: fail(Failure.INVALIDINPUT)
      } catch (_: IOException) {
        fail(Failure.NETWORK)
      }
    running = connection
    try {
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      connection.connectTimeout = 15_000
      connection.readTimeout = 60_000
      headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
      if (connection.responseCode != HttpURLConnection.HTTP_OK) fail(Failure.NETWORK)
      if (connection.contentLengthLong > maxBytes) fail(Failure.TOOLARGE)
      var written = 0L
      val deadline = System.nanoTime() + DEADLINE_NANOS
      connection.inputStream.use { input ->
        FileOutputStream(file).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            written += read
            if (written > maxBytes) fail(Failure.TOOLARGE)
            if (System.nanoTime() > deadline) fail(Failure.NETWORK)
            output.write(buffer, 0, read)
          }
        }
      }
      finished = true
      return mapOf(
        "id" to id,
        "size" to written.toDouble(),
        "mimeType" to connection.getHeaderField("X-File-Mime-Type"),
        "keyVersion" to connection.getHeaderField("X-File-Key-Version"),
      )
    } catch (_: IOException) {
      fail(Failure.NETWORK)
    } finally {
      running = null
      connection.disconnect()
      if (!finished) file.delete()
    }
  }

  fun decrypt(id: String, key: ByteArray, fileExtension: String): Map<String, Any> {
    if (!UUID_PATTERN.matches(id) || !EXTENSION.matches(fileExtension)) fail(Failure.INVALIDINPUT)
    val input = File(directory, "$id.enc")
    try {
      if (!input.isFile) fail(Failure.NOTFOUND)
      val output = File(directory, "$id.$fileExtension")
      ConcordAttachment.decrypt(input, output, key)
      return mapOf("uri" to "file://${output.absolutePath}", "size" to output.length().toDouble())
    } finally {
      input.delete()
    }
  }

  fun decryptV4(
    id: String,
    key: ByteArray,
    fileExtension: String,
    baseContext: ConcordNonmediaV1.AttachmentV4Base,
  ): Map<String, Any> {
    if (!UUID_PATTERN.matches(id) || !EXTENSION.matches(fileExtension)) fail(Failure.INVALIDINPUT)
    val input = File(directory, "$id.enc")
    try {
      if (!input.isFile) fail(Failure.NOTFOUND)
      val output = File(directory, "$id.$fileExtension")
      ConcordAttachment.decryptV4(input, output, key, baseContext)
      return mapOf("uri" to "file://${output.absolutePath}", "size" to output.length().toDouble())
    } finally {
      input.delete()
    }
  }

  // MARK: Streaming Chunked Upload Staging

  fun prepareUploadStream(
    openStream: () -> InputStream,
    envelopeVersion: Int,
    maxPlaintextBytes: Long,
  ): Map<String, Any> {
    if (envelopeVersion != 2 && envelopeVersion != 3) fail(Failure.UNSUPPORTEDFORMAT)
    if (maxPlaintextBytes < 1) fail(Failure.INVALIDINPUT)
    if (!uploadsDirectory.isDirectory && !uploadsDirectory.mkdirs()) fail(Failure.INVALIDINPUT)
    val uploadId = UUID.randomUUID().toString().uppercase()
    val srcFile = File(uploadsDirectory, "$uploadId.src")
    val partFile = File(uploadsDirectory, "$uploadId.part")
    var copied = 0L
    var finished = false
    try {
      openStream().use { input ->
        FileOutputStream(srcFile).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            copied += read
            if (copied > maxPlaintextBytes) fail(Failure.TOOLARGE)
            output.write(buffer, 0, read)
          }
        }
      }
      if (copied < 1) fail(Failure.INVALIDINPUT)
      val header = ConcordAttachment.makeHeader(envelopeVersion, copied)
      val ciphertextBytes = ConcordAttachment.expectedCiphertextLength(envelopeVersion, copied)
      uploads[uploadId] = PreparedUpload(srcFile, partFile, null, header, copied, ciphertextBytes)
      finished = true
      return mapOf(
        "uploadId" to uploadId,
        "envelopeVersion" to envelopeVersion.toDouble(),
        "plaintextBytes" to copied.toDouble(),
        "ciphertextBytes" to ciphertextBytes.toDouble(),
        "chunkSize" to ConcordAttachment.CHUNK_SIZE.toDouble(),
        "totalChunks" to header.totalChunks.toDouble(),
      )
    } catch (e: ConcordCryptoException) {
      throw e
    } catch (_: IOException) {
      fail(Failure.NOTFOUND)
    } finally {
      if (!finished) srcFile.delete()
    }
  }

  fun encryptUploadChunk(uploadId: String, chunkIndex: Long, key: ByteArray): Map<String, Any> {
    val entry = uploads[uploadId] ?: fail(Failure.NOTFOUND)
    val byteLength = ConcordAttachment.encryptChunk(entry.srcFile, entry.partFile, entry.header, chunkIndex, key)
    val partId = UUID.randomUUID().toString().uppercase()
    val current = uploads[uploadId]
    if (current == null) {
      entry.partFile.delete()
      fail(Failure.NOTFOUND)
    }
    current.partId = partId
    return mapOf("partId" to partId, "byteLength" to byteLength.toDouble())
  }

  fun uploadChunk(
    uploadId: String,
    partId: String,
    url: String,
    headers: Map<String, String>,
  ): Map<String, Any?> {
    val target = validateHttpsUrl(url)
    val entry = uploads[uploadId] ?: fail(Failure.NOTFOUND)
    if (entry.partId != partId || !entry.partFile.isFile) fail(Failure.NOTFOUND)
    val byteLength = entry.partFile.length()
    val connection =
      try {
        connect(target) as? HttpURLConnection ?: fail(Failure.INVALIDINPUT)
      } catch (_: IOException) {
        fail(Failure.NETWORK)
      }
    runningUpload = connection
    try {
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      connection.doOutput = true
      connection.requestMethod = "PUT"
      connection.connectTimeout = 15_000
      connection.readTimeout = 60_000
      headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
      connection.setRequestProperty("Content-Type", "application/octet-stream")
      connection.setFixedLengthStreamingMode(byteLength)
      entry.partFile.inputStream().use { input ->
        connection.outputStream.use { output -> input.copyTo(output, 64 * 1024) }
      }
      val status = connection.responseCode
      if (status in 300..399) fail(Failure.NETWORK)
      val bodyStream = if (status in 200..299) connection.inputStream else connection.errorStream
      val body = readBoundedBody(bodyStream)
      if (status == HttpURLConnection.HTTP_OK) {
        entry.partFile.delete()
        if (entry.partId == partId) entry.partId = null
      }
      return mapOf(
        "status" to status.toDouble(),
        "body" to body,
        "retryAfter" to connection.getHeaderField("Retry-After"),
      )
    } catch (e: ConcordCryptoException) {
      throw e
    } catch (_: IOException) {
      fail(Failure.NETWORK)
    } finally {
      runningUpload = null
      connection.disconnect()
    }
  }

  fun resetUpload(uploadId: String) {
    val entry = uploads[uploadId] ?: fail(Failure.NOTFOUND)
    val old = entry.header
    entry.header = ConcordAttachment.Header(old.version, old.flags, old.chunkSize, old.totalChunks, ConcordCrypto.randomBytes(16))
    entry.partId = null
    entry.partFile.delete()
  }

  fun disposeUpload(uploadId: String) {
    val entry = uploads.remove(uploadId) ?: return
    entry.partFile.delete()
    entry.srcFile.delete()
  }

  fun readText(uri: String, maxBytes: Long): String {
    val file = fileFor(uri) ?: fail(Failure.INVALIDINPUT)
    if (file.length() > maxBytes) fail(Failure.TOOLARGE)
    return file.readBytes().toString(Charsets.UTF_8)
  }

  fun clear() {
    uploads.clear()
    directory.deleteRecursively()
  }

  fun cancel() {
    running?.disconnect()
    runningUpload?.disconnect()
  }

  fun delete(uri: String) {
    (fileFor(uri) ?: fail(Failure.INVALIDINPUT)).delete()
  }

  fun fileFor(uri: String): File? {
    if (!uri.startsWith("file://")) return null
    val file = File(uri.removePrefix("file://")).canonicalFile
    return file.takeIf { it.parentFile == directory.canonicalFile && it.isFile && !it.name.endsWith(".enc") }
  }

  private fun validateHttpsUrl(url: String): URL {
    val target =
      try {
        URL(url)
      } catch (_: MalformedURLException) {
        fail(Failure.INVALIDINPUT)
      }
    if (target.protocol != "https" || target.host.isNullOrEmpty() || target.userInfo != null) {
      fail(Failure.INVALIDINPUT)
    }
    return target
  }

  private fun readBoundedBody(stream: InputStream?): String {
    if (stream == null) return ""
    val out = ArrayList<Byte>()
    val buf = ByteArray(1024)
    stream.use { input ->
      while (out.size < MAX_UPLOAD_BODY_BYTES) {
        val read = input.read(buf, 0, minOf(buf.size, MAX_UPLOAD_BODY_BYTES - out.size))
        if (read < 0) break
        for (i in 0 until read) out.add(buf[i])
      }
    }
    return String(out.toByteArray(), Charsets.UTF_8)
  }

  private companion object {
    val UUID_PATTERN = Regex("^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$")
    val EXTENSION = Regex("^[a-z0-9]{1,8}$")
    const val DEADLINE_NANOS = 30L * 60 * 1_000_000_000
    const val MAX_UPLOAD_BODY_BYTES = 16 * 1024
  }
}

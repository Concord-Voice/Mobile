package com.concordvoice.crypto

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConcordAttachmentUploadTest {
  private class FakePutConnection(
    url: URL,
    private val status: Int,
    private val body: String = "",
  ) : HttpURLConnection(url) {
    val sent = ByteArrayOutputStream()
    override fun connect() {}
    override fun disconnect() {}
    override fun usingProxy() = false
    override fun getOutputStream() = sent
    override fun getResponseCode() = status
    override fun getInputStream(): InputStream = ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
    override fun getErrorStream(): InputStream = ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
    override fun getHeaderField(name: String?): String? = if (name == "Retry-After" && status == 429) "3" else null
  }

  @Test fun v2AndV3ChunkEncryptDecryptRoundTripAndFreshIv() {
    val dir = Files.createTempDirectory("concord-att-up").toFile()
    try {
      val files = ConcordAttachmentFiles(dir)
      val key = ByteArray(32) { it.toByte() }
      val plain = ByteArray(8_388_608 + 512) { (it and 0xff).toByte() }
      for (version in listOf(2, 3)) {
        val prepared = files.prepareUploadStream({ ByteArrayInputStream(plain) }, version, 32L * 1024 * 1024)
        val uploadId = prepared.getValue("uploadId") as String
        assertEquals(2.0, prepared.getValue("totalChunks"))
        val combined = ByteArrayOutputStream()
        for (idx in 0L until 2L) {
          val enc = files.encryptUploadChunk(uploadId, idx, key)
          assertTrue((enc.getValue("byteLength") as Double) > 0.0)
          val part = File(files.uploadsDirectory, "$uploadId.part").readBytes()
          if (idx == 0L) {
            files.encryptUploadChunk(uploadId, idx, key)
            val retryPart = File(files.uploadsDirectory, "$uploadId.part").readBytes()
            assertFalse(part.contentEquals(retryPart))
          }
          combined.write(part)
        }
        val encFile = File(dir, "assembled-v$version.enc").apply { writeBytes(combined.toByteArray()) }
        val outFile = File(dir, "out-v$version.bin")
        ConcordAttachment.decrypt(encFile, outFile, key)
        assertArrayEquals(plain, outFile.readBytes())
        files.disposeUpload(uploadId)
      }
    } finally {
      dir.deleteRecursively()
    }
  }

  @Test fun uploadChunkDeletesPartOn200AndRetainsOn401() {
    val dir = Files.createTempDirectory("concord-att-http").toFile()
    try {
      var nextStatus = 401
      val files = ConcordAttachmentFiles(dir) { url -> FakePutConnection(url, nextStatus, "err") }
      val key = ByteArray(32) { 0x33 }
      val prepared = files.prepareUploadStream({ ByteArrayInputStream("hello".toByteArray()) }, 3, 1024)
      val uploadId = prepared.getValue("uploadId") as String
      val partId = files.encryptUploadChunk(uploadId, 0, key).getValue("partId") as String
      val partFile = File(files.uploadsDirectory, "$uploadId.part")

      val res401 = files.uploadChunk(uploadId, partId, "https://example.test/chunk/0", emptyMap())
      assertEquals(401.0, res401["status"])
      assertTrue(partFile.isFile)

      nextStatus = 200
      val res200 = files.uploadChunk(uploadId, partId, "https://example.test/chunk/0", emptyMap())
      assertEquals(200.0, res200["status"])
      assertFalse(partFile.isFile)

      files.resetUpload(uploadId)
      files.disposeUpload(uploadId)
      assertFalse(File(files.uploadsDirectory, "$uploadId.src").isFile)
    } finally {
      dir.deleteRecursively()
    }
  }
}

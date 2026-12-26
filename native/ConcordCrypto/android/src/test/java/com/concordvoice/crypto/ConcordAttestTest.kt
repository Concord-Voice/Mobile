package com.concordvoice.crypto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class ConcordAttestTest {
  @Test
  fun capabilityReasonOrder() {
    assertEquals("play_services_unavailable", ConcordAttestModule.capabilityReason(false, 1234L, true))
    assertEquals("unconfigured", ConcordAttestModule.capabilityReason(true, null, true))
    assertEquals("unconfigured", ConcordAttestModule.capabilityReason(true, 0L, true))
    assertEquals("sdk_not_linked", ConcordAttestModule.capabilityReason(true, 1234L, false))
    assertEquals("supported", ConcordAttestModule.capabilityReason(true, 1234L, true))
  }

  @Test
  fun requestHashIsVersionBoundAndBase64UrlNoPad() {
    val h1 = ConcordAttestModule.computeRequestHash("Y2hhbGxlbmdl", "1.0.0(1)")
    val h2 = ConcordAttestModule.computeRequestHash("Y2hhbGxlbmdl", "1.0.0(2)")
    val h1Repeat = ConcordAttestModule.computeRequestHash("Y2hhbGxlbmdl", "1.0.0(1)")
    assertEquals(43, h1.length)
    assertEquals(h1, h1Repeat)
    assertNotEquals(h1, h2)
    assertEquals(-1, h1.indexOf('='))
    assertEquals(-1, h1.indexOf('+'))
    assertEquals(-1, h1.indexOf('/'))
  }

  @Test(expected = IllegalArgumentException::class)
  fun requestHashRejectsEmptyChallenge() {
    ConcordAttestModule.computeRequestHash("", "1.0.0(1)")
  }

  @Test(expected = IllegalArgumentException::class)
  fun requestHashRejectsNonCanonicalChallenge() {
    ConcordAttestModule.computeRequestHash("not base64!", "1.0.0(1)")
  }
}

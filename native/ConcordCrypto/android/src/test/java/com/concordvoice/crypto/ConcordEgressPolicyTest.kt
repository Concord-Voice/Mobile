package com.concordvoice.crypto

import java.net.InetAddress
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConcordEgressPolicyTest {
  // Address literals, so nothing is looked up.
  private fun isPublic(literal: String) =
    ConcordEgressPolicy.isPublicAddress(InetAddress.getByName(literal))

  @Test
  fun refusesPrivateAndSpecialUseAddresses() {
    for (address in
      listOf(
        "127.0.0.1", "10.0.0.1", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1",
        "0.0.0.0", "224.0.0.1", "192.0.2.1", "192.88.99.1", "198.51.100.7", "203.0.113.9",
        "::1", "::", "fe80::1", "fc00::1", "ff02::1", "100::1", "4000::1", "2001::1",
        "2001:20::1", "2001:db8::1", "2002:a00:1::1", "3fff::1", "64:ff9b::a00:1",
        "64:ff9b:1::1", "::ffff:127.0.0.1",
      )) {
      assertFalse(address, isPublic(address))
    }
  }

  @Test
  fun allowsPublicAddresses() {
    for (address in
      listOf(
        "93.184.216.34", "1.1.1.1", "2606:2800:220:1:248:1893:25c8:1946",
        "2001:4860:4860::8888", "64:ff9b::5db8:d822",
      )) {
      assertTrue(address, isPublic(address))
    }
  }
}

import XCTest
@testable import ConcordCrypto

final class ConcordLinkPreviewTests: XCTestCase {
  func testClassifyAddressBlocksTier1AndTier2() {
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("127.0.0.1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("::1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("10.0.0.1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("172.16.5.4"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("192.168.1.1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("169.254.169.254"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("100.64.0.1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("fe80::1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("fc00::1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("::ffff:127.0.0.1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("2001:db8::1"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("0.0.0.0"), .publicAddress)
    XCTAssertNotEqual(ConcordEgressPolicy.classifyAddress("224.0.0.1"), .publicAddress)
  }

  func testClassifyAddressAllowsPublicAddresses() {
    XCTAssertEqual(ConcordEgressPolicy.classifyAddress("93.184.216.34"), .publicAddress)
    XCTAssertEqual(ConcordEgressPolicy.classifyAddress("1.1.1.1"), .publicAddress)
    XCTAssertEqual(ConcordEgressPolicy.classifyAddress("2606:2800:220:1:248:1893:25c8:1946"), .publicAddress)
  }

  func testIsIpLiteralHost() {
    XCTAssertTrue(ConcordEgressPolicy.isIpLiteralHost("127.0.0.1"))
    XCTAssertTrue(ConcordEgressPolicy.isIpLiteralHost("[::1]"))
    XCTAssertTrue(ConcordEgressPolicy.isIpLiteralHost("0x7f000001"))
    XCTAssertTrue(ConcordEgressPolicy.isIpLiteralHost("2130706433"))
    XCTAssertFalse(ConcordEgressPolicy.isIpLiteralHost("example.com"))
    XCTAssertFalse(ConcordEgressPolicy.isIpLiteralHost("concordvoice.chat"))
  }

  func testFetchLinkPreviewHopRejectsUnsafeUrls() {
    XCTAssertThrowsError(
      try ConcordHttpFetcher.fetchLinkPreviewHop(
        rawUrl: "http://example.com",
        headers: [:],
        maxBytes: 1024
      )
    )
    XCTAssertThrowsError(
      try ConcordHttpFetcher.fetchLinkPreviewHop(
        rawUrl: "https://127.0.0.1/test",
        headers: [:],
        maxBytes: 1024
      )
    )
    XCTAssertThrowsError(
      try ConcordHttpFetcher.fetchLinkPreviewHop(
        rawUrl: "https://example.com:8443/test",
        headers: [:],
        maxBytes: 1024
      )
    )
  }

  func testBackdropAnalyzerRejectsSvgDataUri() {
    XCTAssertNil(ConcordImageBackdropAnalyzer.decodeDataUri("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="))
  }
}

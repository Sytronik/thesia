import AppKit
import XCTest

final class ViewerUI: XCTestCase {
    // Sample the plot away from the controls, text and colour scale.
    private func renderedPlot(_ png: Data) throws -> Bool {
        let image = try XCTUnwrap(NSBitmapImageRep(data: png))
        let width = image.pixelsWide
        let height = image.pixelsHigh
        var colors = Set<NSColor>()
        for y in stride(from: height * 35 / 100, to: height * 48 / 100, by: 2) {
            for x in stride(from: width / 2, to: width * 8 / 10, by: 3) {
                if let color = image.colorAt(x: x, y: y) {
                    colors.insert(color)
                    if colors.count >= 32 { return true }
                }
            }
        }
        return false
    }

    @MainActor
    func testInstalledViewer() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let bundle = URL(fileURLWithPath: try XCTUnwrap(env["THESIA_DESKTOP"]))
        let fixtures = URL(fileURLWithPath: try XCTUnwrap(env["THESIA_AUDIO"]))
        let app = XCUIApplication(url: bundle)
        let home = try XCTUnwrap(env["THESIA_PROFILE"])
        app.launchEnvironment = ["HOME": home, "CFFIXED_USER_HOME": home]
        let window = app.windows.firstMatch
        func save(_ name: String, png: Data) {
            let image = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
            image.name = name
            image.lifetime = .keepAlways
            add(image)
        }
        func text(_ name: String) -> XCUIElement {
            app.staticTexts.matching(NSPredicate(format: "value == %@ OR label == %@", name, name)).firstMatch
        }
        func open(_ name: String) throws {
            let command = Process()
            command.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            command.arguments = ["-a", bundle.path, fixtures.appendingPathComponent(name).path]
            try command.run()
            command.waitUntilExit()
            XCTAssertEqual(command.terminationStatus, 0)
            XCTAssertTrue(text(name).waitForExistence(timeout: 45))
        }
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(window.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 30))
        try open("mono.wav")
        try open("stereo.wav")
        let mono = text("mono.wav")
        let stereo = text("stereo.wav")
        XCTAssertLessThan(mono.frame.minY, stereo.frame.minY)
        mono.click()
        let deadline = ContinuousClock.now + .seconds(45)
        while true {
            let png = window.screenshot().pngRepresentation
            if try renderedPlot(png) {
                save("loaded", png: png)
                break
            }
            guard ContinuousClock.now < deadline else {
                save("failed", png: png)
                XCTFail("Expected a painted spectrogram within 45 seconds")
                return
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        app.buttons["Play"].click()
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
        app.buttons["Forward 1 s"].click()
        stereo.click()
        app.buttons["Pause"].click()
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 5))
        save("paused", png: window.screenshot().pngRepresentation)
        app.typeKey(.delete, modifierFlags: [])
        XCTAssertTrue(stereo.waitForNonExistence(timeout: 10))
        XCTAssertTrue(mono.exists)
        save("complete", png: window.screenshot().pngRepresentation)
    }
}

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
    func testInstalledViewer() async throws {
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
        // WebKit reports the toolbar inside a scroll view. Clicking the AX
        // button directly can scroll away from an already visible control.
        func clickButton(_ name: String) {
            let button = app.buttons[name]
            XCTAssertTrue(button.isEnabled)
            let frame = button.frame
            let center = CGPoint(x: frame.midX, y: frame.midY)
            let bounds = window.frame
            XCTAssertTrue(bounds.contains(center))
            window.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: center.x - bounds.minX, dy: center.y - bounds.minY))
                .click()
        }
        func open(_ name: String) async throws {
            let opened = try await NSWorkspace.shared.open(
                [fixtures.appendingPathComponent(name)],
                withApplicationAt: bundle,
                configuration: NSWorkspace.OpenConfiguration()
            )
            XCTAssertEqual(
                opened.bundleURL?.resolvingSymlinksInPath().path,
                bundle.resolvingSymlinksInPath().path
            )
            XCTAssertTrue(text(name).waitForExistence(timeout: 45), "Missing track \(name)")
        }
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(window.waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 30))
        // Play appears before React's effects finish registering the Tauri
        // open-files listener. Launch Services does not replay an early event.
        try await Task.sleep(for: .seconds(2))
        try await open("mono.wav")
        try await open("stereo.wav")
        let mono = text("mono.wav")
        let stereo = text("stereo.wav")
        XCTAssertLessThan(mono.frame.minY, stereo.frame.minY)
        mono.click()
        if env["THESIA_CHECK_PLOT"] == "false" {
            print("Checking installed app interactions only")
            save("loaded", png: window.screenshot().pngRepresentation)
        } else {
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
                try await Task.sleep(for: .milliseconds(250))
            }
        }
        clickButton("Play")
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
        clickButton("Forward 1 s")
        stereo.click()
        clickButton("Pause")
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 5))
        save("paused", png: window.screenshot().pngRepresentation)
        app.typeKey(.delete, modifierFlags: [])
        XCTAssertTrue(stereo.waitForNonExistence(timeout: 10))
        XCTAssertTrue(mono.exists)
        save("complete", png: window.screenshot().pngRepresentation)
    }
}

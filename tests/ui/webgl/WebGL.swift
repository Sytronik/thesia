import AppKit
import WebKit

// Give WKWebView a real window even when the VM cannot composite WebGL layers.
let app = NSApplication.shared
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 256, height: 128),
                      styleMask: [.titled], backing: .buffered, defer: false)
let view = WKWebView(frame: window.contentView!.bounds)

final class ResultHandler: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        print(message.body)
        exit(message.name == "passed" ? 0 : 1)
    }
}

let handler = ResultHandler()
view.configuration.userContentController.add(handler, name: "passed")
view.configuration.userContentController.add(handler, name: "failed")
window.contentView = view
window.makeKeyAndOrderFront(nil)
let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
view.loadFileURL(directory.appendingPathComponent("index.html"), allowingReadAccessTo: directory)
DispatchQueue.main.asyncAfter(deadline: .now() + 45) {
    print("Timed out waiting for WebGL 2 pixel checks")
    exit(1)
}
app.run()

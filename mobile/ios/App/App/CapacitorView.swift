import SwiftUI
import Capacitor

/// 应用内插件需要显式注册到 bridge；CAPBridgeViewController 默认只发现 Pod/SPM 插件。
final class WorkbenchBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(WorkbenchNetworkPlugin())
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        WorkbenchBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

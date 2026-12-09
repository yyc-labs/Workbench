import AVFoundation
import Capacitor
import Foundation
import Security
import UIKit

/// 本地原生插件：WSS + SPKI Pinning、设备密钥、扫码与 SQLCipher 口令。
/// 信任顺序固定：证书链信任（自签=该证书本身）→ IP SAN 主机名 → SPKI 指纹。
@objc(WorkbenchNetworkPlugin)
public class WorkbenchNetworkPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WorkbenchNetworkPlugin"
    public let jsName = "WorkbenchNetwork"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signChallenge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureDeviceKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanPairingQr", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDatabasePassphrase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDatabaseFileSizes", returnType: CAPPluginReturnPromise),
    ]

    private static let deviceKeyTag = "dev.workbench.remote.devicekey"
    private static let deviceKeyEnclaveTag = "dev.workbench.remote.devicekey.enclave"
    private static let dbPassphraseService = "dev.workbench.remote.dbpassphrase"

    private var session: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var socketDelegate: SocketDelegate?
    private var scanner: QRScannerController?

    @objc func connect(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"), let spki = call.getString("spkiSha256"), let url = URL(string: urlString) else {
            call.reject("Missing connect parameters.")
            return
        }
        disconnectSocket()
        let delegate = SocketDelegate(expectedSpki: spki)
        // 旧 socket 的回调必须能被识别并忽略，否则会误清新连接并触发多余重连。
        delegate.onMessage = { [weak self, weak delegate] text in
            guard let self = self, let delegate = delegate, self.socketDelegate === delegate else { return }
            self.notifyListeners("message", data: ["frame": text])
        }
        delegate.onClosed = { [weak self, weak delegate] code, reason in
            guard let self = self, let delegate = delegate, self.socketDelegate === delegate else { return }
            self.socket = nil
            self.socketDelegate = nil
            self.notifyListeners("closed", data: ["code": code, "reason": reason])
        }
        let configuration = URLSessionConfiguration.default
        configuration.waitsForConnectivity = false
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        let socket = session.webSocketTask(with: url)
        self.socketDelegate = delegate
        self.session = session
        self.socket = socket
        socket.resume()
        receiveLoop(on: socket)
        call.resolve(["sessionId": ""])
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let frame = call.getString("frame"), let socket = socket else {
            call.reject("socket_not_open")
            return
        }
        socket.send(.string(frame)) { error in
            if let error = error {
                call.reject("send_failed: \(error.localizedDescription)")
            } else {
                call.resolve()
            }
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        disconnectSocket()
        call.resolve()
    }

    @objc func ensureDeviceKey(_ call: CAPPluginCall) {
        do {
            let key = try loadOrCreateDeviceKey()
            let spki = try spkiFromKey(key.key)
            call.resolve(["spki": spki, "hardwareBacked": key.hardwareBacked])
        } catch {
            call.reject("device_key_failed: \(error.localizedDescription)")
        }
    }

    @objc func signChallenge(_ call: CAPPluginCall) {
        guard let payload = call.getString("payload"), let data = Data(base64URLEncoded: payload) else {
            call.reject("Missing payload.")
            return
        }
        do {
            let key = try loadOrCreateDeviceKey()
            var error: Unmanaged<CFError>?
            guard let signature = SecKeyCreateSignature(key.key, .ecdsaSignatureMessageX962SHA256, data as CFData, &error) as Data? else {
                throw NSError(domain: "WorkbenchNetwork", code: -1, userInfo: [NSLocalizedDescriptionKey: "Signature failed."])
            }
            call.resolve(["signature": signature.base64URLEncodedString()])
        } catch {
            call.reject("sign_failed: \(error.localizedDescription)")
        }
    }

    @objc func scanPairingQr(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard let viewController = self.bridge?.viewController else {
                call.reject("qr_scan_failed: no_view_controller")
                return
            }
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    guard granted else {
                        call.reject("qr_scan_failed: camera_permission_denied")
                        return
                    }
                    let scanner = QRScannerController()
                    scanner.onResult = { [weak self] value in
                        self?.scanner = nil
                        if let value = value {
                            call.resolve(["payload": value])
                        } else {
                            call.reject("qr_scan_failed: cancelled")
                        }
                    }
                    self.scanner = scanner
                    viewController.present(scanner, animated: true)
                }
            }
        }
    }

    @objc func getDatabasePassphrase(_ call: CAPPluginCall) {
        do {
            call.resolve(["passphrase": try loadOrCreateDatabasePassphrase()])
        } catch {
            call.reject("db_key_failed: \(error.localizedDescription)")
        }
    }

    @objc func getDatabaseFileSizes(_ call: CAPPluginCall) {
        let base = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("CapacitorDatabase/workbench_remoteSQLite.db")
        let sizes = ["db": base, "wal": URL(fileURLWithPath: base.path + "-wal"), "shm": URL(fileURLWithPath: base.path + "-shm")]
        var result: [String: Int64] = [:]
        for (key, url) in sizes {
            let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
            result[key] = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
        }
        call.resolve(result)
    }

    // MARK: - Socket helpers

    private func receiveLoop(on socket: URLSessionWebSocketTask) {
        socket.receive { [weak self, weak socket] result in
            guard let self = self, let socket = socket, self.socket === socket else { return }
            switch result {
            case .success(let message):
                if case .string(let text) = message {
                    self.socketDelegate?.deliver(text)
                }
                self.receiveLoop(on: socket)
            case .failure(let error):
                self.notifyListeners("closed", data: ["code": 1006, "reason": error.localizedDescription])
                self.socket = nil
                self.socketDelegate = nil
            }
        }
    }

    private func disconnectSocket() {
        socket?.cancel(with: .normalClosure, reason: nil)
        session?.invalidateAndCancel()
        socket = nil
        session = nil
        socketDelegate = nil
    }

    // MARK: - Keys

    private struct DeviceKey {
        let key: SecKey
        let hardwareBacked: Bool
    }

    private func loadOrCreateDeviceKey() throws -> DeviceKey {
        if let existing = loadKeyFromKeychain(tag: WorkbenchNetworkPlugin.deviceKeyEnclaveTag) {
            return DeviceKey(key: existing, hardwareBacked: true)
        }
        if let existing = loadKeyFromKeychain(tag: WorkbenchNetworkPlugin.deviceKeyTag) {
            return DeviceKey(key: existing, hardwareBacked: false)
        }
        if let secureEnclave = createKey(tag: WorkbenchNetworkPlugin.deviceKeyEnclaveTag, useEnclave: true) {
            return DeviceKey(key: secureEnclave, hardwareBacked: true)
        }
        if let software = createKey(tag: WorkbenchNetworkPlugin.deviceKeyTag, useEnclave: false) {
            return DeviceKey(key: software, hardwareBacked: false)
        }
        throw NSError(domain: "WorkbenchNetwork", code: -2, userInfo: [NSLocalizedDescriptionKey: "Could not create a device key."])
    }

    private func keyQuery(tag: String) -> [String: Any] {
        return [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: Data(tag.utf8),
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecReturnRef as String: true,
        ]
    }

    private func loadKeyFromKeychain(tag: String) -> SecKey? {
        var item: CFTypeRef?
        let status = SecItemCopyMatching(keyQuery(tag: tag) as CFDictionary, &item)
        guard status == errSecSuccess, let item = item else { return nil }
        return (item as! SecKey)
    }

    private func createKey(tag: String, useEnclave: Bool) -> SecKey? {
        var attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: Data(tag.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ],
        ]
        if useEnclave {
            attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
        }
        var error: Unmanaged<CFError>?
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) as SecKey? else {
            return nil
        }
        return key
    }

    private func spkiFromKey(_ key: SecKey) throws -> String {
        guard let publicKey = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(publicKey, nil) as Data? else {
            throw NSError(domain: "WorkbenchNetwork", code: -3, userInfo: [NSLocalizedDescriptionKey: "Missing public key."])
        }
        // ANSI X9.63 (04||X||Y) → SubjectPublicKeyInfo DER（P-256 固定头）。
        let header = Data(hex: "3059301306072a8648ce3d020106082a8648ce3d030107034200")
        return (header + raw).base64URLEncodedString()
    }

    private func loadOrCreateDatabasePassphrase() throws -> String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: WorkbenchNetworkPlugin.dbPassphraseService,
            kSecReturnData as String: true,
        ]
        var item: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data {
            return String(decoding: data, as: UTF8.self)
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let passphrase = Data(bytes).base64URLEncodedString()
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: WorkbenchNetworkPlugin.dbPassphraseService,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecAttrSynchronizable as String: false,
            kSecValueData as String: Data(passphrase.utf8),
        ]
        SecItemDelete(addQuery as CFDictionary)
        let status = SecItemAdd(addQuery as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: "WorkbenchNetwork", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Keychain write failed."])
        }
        return passphrase
    }
}

// MARK: - Socket delegate

final class SocketDelegate: NSObject, URLSessionWebSocketDelegate {
    private let expectedSpki: String
    var onMessage: ((String) -> Void)?
    var onClosed: ((Int, String) -> Void)?
    private var closedNotified = false

    init(expectedSpki: String) {
        self.expectedSpki = expectedSpki
    }

    func deliver(_ text: String) {
        onMessage?(text)
    }

    /// didCloseWith 与 didCompleteWithError 可能先后都触发，只上报一次，避免叠加重连。
    private func notifyClosed(_ code: Int, _ reason: String) {
        guard !closedNotified else { return }
        closedNotified = true
        onClosed?(code, reason)
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let serverTrust = challenge.protectionSpace.serverTrust else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        var error: CFError?
        SecTrustSetPolicies(serverTrust, SecPolicyCreateSSL(true, challenge.protectionSpace.host as CFString))
        // 自签证书以自己的叶子证书为锚点；只信任这一张，不额外信任系统 CA。
        if let certificate = SecTrustGetCertificateAtIndex(serverTrust, 0) {
            SecTrustSetAnchorCertificates(serverTrust, [certificate] as CFArray)
            SecTrustSetAnchorCertificatesOnly(serverTrust, true)
        }
        let trusted = SecTrustEvaluateWithError(serverTrust, &error)
        guard trusted, let certificate = SecTrustGetCertificateAtIndex(serverTrust, 0) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let publicKey = SecCertificateCopyKey(certificate)
        guard let publicKey = publicKey, let raw = SecKeyCopyExternalRepresentation(publicKey, nil) as Data? else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let header = Data(hex: "3059301306072a8648ce3d020106082a8648ce3d030107034200")
        let spki = (header + raw).base64URLEncodedString()
        guard spki == expectedSpki else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: serverTrust))
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        let text = reason.flatMap { String(data: $0, encoding: .utf8) } ?? "closed"
        notifyClosed(Int(closeCode.rawValue), text)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error = error {
            notifyClosed(1006, error.localizedDescription)
        }
    }
}

// MARK: - QR scanner

final class QRScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onResult: ((String?) -> Void)?
    private let captureSession = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        configureSession()
        addCancelButton()
    }

    private func configureSession() {
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              captureSession.canAddInput(input) else {
            return
        }
        captureSession.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard captureSession.canAddOutput(output) else { return }
        captureSession.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: captureSession)
        layer.frame = view.bounds
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        previewLayer = layer
        DispatchQueue.global(qos: .userInitiated).async { [captureSession] in
            captureSession.startRunning()
        }
    }

    private func addCancelButton() {
        let button = UIButton(type: .system)
        button.setTitle("取消", for: .normal)
        button.tintColor = .white
        button.addTarget(self, action: #selector(cancel), for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(button)
        NSLayoutConstraint.activate([
            button.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            button.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
        ])
    }

    @objc private func cancel() {
        finish(nil)
    }

    private func finish(_ value: String?) {
        captureSession.stopRunning()
        dismiss(animated: true) { [onResult] in
            onResult?(value)
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject, let value = object.stringValue else { return }
        output.setMetadataObjectsDelegate(nil, queue: nil)
        finish(value)
    }
}

// MARK: - Base64 helpers

private extension Data {
    init?(hex: String) {
        var data = Data(capacity: hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
            data.append(byte)
            index = next
        }
        self = data
    }

    init?(base64URLEncoded string: String) {
        var value = string.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while value.count % 4 != 0 { value += "=" }
        self.init(base64Encoded: value)
    }

    func base64URLEncodedString() -> String {
        return self.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
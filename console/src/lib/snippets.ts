// Ready-to-copy integration snippets with the project's values filled in.

const q = (s: string) => JSON.stringify(s)

export function h5Snippet(gateway: string, appKey: string) {
  return `<!-- 放在 <head> 里尽早同步加载，SDK 会从页面一开始就缓存 console 和网络记录 -->
<script src="${gateway}/sdk.js"></script>
<script>
  RemoteWebviewDebugger.run(${q(gateway)}, ${q(appKey)}, {
    userId: null,       // 可选：当前登录用户 ID，方便按用户查找设备
    helpButton: true,   // 显示求助浮标
  })
</script>`
}

/** SRI value for the `integrity` attribute; tolerates a gateway that returns the bare base64 digest. */
export function sriValue(integrity: string) {
  return /^sha(256|384|512)-/.test(integrity) ? integrity : `sha384-${integrity}`
}

export function pinnedSdkUrl(gateway: string, version: string) {
  return `${gateway}/sdk/${encodeURIComponent(version)}/sdk.js`
}

/** Same as h5Snippet, but loads an exact SDK version guarded by Subresource Integrity (section 12). */
export function h5PinnedSnippet(gateway: string, appKey: string, version: string, integrity: string) {
  return `<!-- 固定版本 ${version}，带完整性校验（SRI）。网关升级后需更新版本号和 integrity -->
<script src="${pinnedSdkUrl(gateway, version)}"
        integrity="${sriValue(integrity)}"
        crossorigin="anonymous"></script>
<script>
  RemoteWebviewDebugger.run(${q(gateway)}, ${q(appKey)}, {
    userId: null,       // 可选：当前登录用户 ID，方便按用户查找设备
    helpButton: true,   // 显示求助浮标
  })
</script>`
}

export function iosSnippet(gateway: string, appKey: string) {
  return `import WebKit

/// 在 webView.load(...) 之前调用：下载一次 SDK，并在 documentStart 注入到主框架。
enum RemoteWebviewDebugger {
    static let gateway = ${q(gateway)}
    static let appKey = ${q(appKey)}

    /// 每次安装固定的 deviceId（UUID v4），保证设备码不变。
    static var deviceId: String {
        let key = "rwd.deviceId"
        if let id = UserDefaults.standard.string(forKey: key) { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: key)
        return id
    }

    static func install(into controller: WKUserContentController,
                        userId: String?,
                        completion: @escaping () -> Void) {
        let url = URL(string: "\\(gateway)/sdk.js")!
        URLSession.shared.dataTask(with: url) { data, _, _ in
            DispatchQueue.main.async {
                defer { completion() }
                guard let data, let sdk = String(data: data, encoding: .utf8) else { return }
                let info = Bundle.main.infoDictionary
                let options: [String: Any] = [
                    "deviceId": deviceId,
                    "userId": userId ?? NSNull(),
                    "helpButton": true,
                    "app": [
                        "name": info?["CFBundleName"] as? String ?? "",
                        "version": info?["CFBundleShortVersionString"] as? String ?? "",
                    ],
                ]
                let json = String(data: try! JSONSerialization.data(withJSONObject: options), encoding: .utf8)!
                let source = sdk + "\\n;RemoteWebviewDebugger.run(\\"\\(gateway)\\", \\"\\(appKey)\\", \\(json));"
                controller.addUserScript(WKUserScript(source: source,
                                                      injectionTime: .atDocumentStart,
                                                      forMainFrameOnly: true))
            }
        }.resume()
    }
}

// 用法：
// let config = WKWebViewConfiguration()
// RemoteWebviewDebugger.install(into: config.userContentController, userId: currentUserId) {
//     webView.load(URLRequest(url: pageURL))
// }`
}

export function androidSnippet(gateway: string, appKey: string, allowedOrigins: string[]) {
  const rules = allowedOrigins.length ? allowedOrigins.map((o) => q(o)).join(', ') : q('*')
  return `import android.content.Context
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.net.URL
import java.util.UUID
import kotlin.concurrent.thread

// 依赖：implementation("androidx.webkit:webkit:1.12.0")
// WebView 需开启 settings.javaScriptEnabled = true 和 settings.domStorageEnabled = true
object RemoteWebviewDebugger {
    private const val GATEWAY = ${q(gateway)}
    private const val APP_KEY = ${q(appKey)}

    /** 每次安装固定的 deviceId（UUID v4），保证设备码不变。 */
    private fun deviceId(context: Context): String {
        val prefs = context.getSharedPreferences("rwd", Context.MODE_PRIVATE)
        return prefs.getString("deviceId", null)
            ?: UUID.randomUUID().toString().also { prefs.edit().putString("deviceId", it).apply() }
    }

    /** 在 webView.loadUrl(...) 之前调用：下载一次 SDK，并在 document start 注入。 */
    fun install(webView: WebView, userId: String?, onReady: () -> Unit) {
        val context = webView.context
        thread {
            val sdk = runCatching { URL("$GATEWAY/sdk.js").readText() }.getOrNull()
            webView.post {
                if (sdk != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                    val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
                    val options = JSONObject()
                        .put("deviceId", deviceId(context))
                        .put("userId", userId ?: JSONObject.NULL)
                        .put("helpButton", true)
                        .put("app", JSONObject()
                            .put("name", context.applicationInfo.loadLabel(context.packageManager).toString())
                            .put("version", pkg.versionName ?: ""))
                    val script = "$sdk\\n;RemoteWebviewDebugger.run(" +
                        "\${JSONObject.quote(GATEWAY)}, \${JSONObject.quote(APP_KEY)}, $options);"
                    WebViewCompat.addDocumentStartJavaScript(webView, script, setOf(${rules}))
                }
                onReady()
            }
        }
    }
}

// 用法：
// RemoteWebviewDebugger.install(webView, currentUserId) { webView.loadUrl(pageUrl) }`
}

export function hostedMcpCommand(gateway: string, key: string) {
  return `claude mcp add --transport http rwd ${gateway}/mcp --header "Authorization: Bearer ${key}"`
}

export function localMcpCommand(gateway: string, key: string) {
  return `claude mcp add rwd -e RWD_API_KEY=${key} -- rwd mcp --gateway ${gateway}`
}

export function mcpJsonConfig(gateway: string, key: string) {
  return JSON.stringify(
    { mcpServers: { rwd: { type: 'http', url: `${gateway}/mcp`, headers: { Authorization: `Bearer ${key}` } } } },
    null,
    2,
  )
}

// ---- 接入说明 (routes/docs.tsx) ----

/** Host part of the gateway URL, for CSP. */
export function gatewayOrigins(gateway: string) {
  try {
    const u = new URL(gateway)
    const ws = u.protocol === 'https:' ? 'wss:' : 'ws:'
    return { http: `${u.protocol}//${u.host}`, ws: `${ws}//${u.host}` }
  } catch {
    return { http: 'https://rwd.example.com', ws: 'wss://rwd.example.com' }
  }
}

/** Every run() option, annotated. */
export function h5FullSnippet(gateway: string, appKey: string) {
  return `<script src="${gateway}/sdk.js"></script>
<script>
  RemoteWebviewDebugger.run(${q(gateway)}, ${q(appKey)}, {
    userId: window.currentUser?.id ?? null, // 可选：登录用户，控制台和 agent 可按用户找设备
    helpButton: true,                       // 可选：显示「求助」浮标（与项目策略取或）
    app: { name: "商城", version: "5.12.0" }, // 可选：宿主 App 信息，H5 独立页面可不传
    // 以下只在 App 原生注入时使用，见「App 原生接入」
    // deviceId, nativeKey, deviceToken, nativeApproval
  }).then(({ deviceCode, status }) => {
    console.log("Remote Debugger 设备码", deviceCode, status) // 例如 GSJH-EV2J online
  })
</script>`
}

export function jsApiSnippet() {
  return `const s = RemoteWebviewDebugger.status()
// { deviceCode: "GSJH-EV2J", status: "online", control: "none", help: false,
//   label: "p1", deviceId, pageId, version, deviceToken, level, config, pending }

RemoteWebviewDebugger.help(true)          // 发起求助（再传 false 取消）
RemoteWebviewDebugger.setUser("u-42")     // 登录 / 切换用户后更新，会自动重连一次
RemoteWebviewDebugger.stop()              // 断开并移除界面，例如用户关闭了远程排查`
}

export function cspSnippet(gateway: string) {
  const o = gatewayOrigins(gateway)
  return `Content-Security-Policy:
  script-src 'self' ${o.http};
  connect-src 'self' ${o.http} ${o.ws};`
}

export function maskSnippet() {
  return `<!-- 快照、截图、console 里显示为 •••• -->
<span class="user-phone" data-rwd-mask>138 0013 8000</span>
<input name="idCard" data-rwd-mask>

<!-- agent 点击前，先在设备上弹窗让用户确认 -->
<button id="submit-order" data-rwd-confirm>提交订单</button>`
}

export function swiftNativeSnippet(gateway: string, appKey: string) {
  return `import UIKit
import WebKit

/// 参考 examples/mock-app/Sources/RWDMockApp/RWDNative.swift 的精简版。
/// 每个 WKWebView 创建前调用 RWD.shared.install(into: configuration)。
final class RWD: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    static let shared = RWD()
    let gateway = ${q(gateway)}
    let appKey = ${q(appKey)}
    var userId: String?
    var onState: (([String: Any]) -> Void)?   // 驱动原生状态条、接管 / 交还 / 结束按钮
    var onPending: (([String: Any]?) -> Void)? // 接入审批、敏感操作确认（原生弹窗）

    /// 只有 App 知道的密钥：页面脚本（包括 agent 的 evaluate_script）拿不到，
    /// 所以无法冒充用户交还控制权或批准接入。
    private let nativeKey = UUID().uuidString + UUID().uuidString
    private var sdk: String?
    private let defaults = UserDefaults.standard
    private let controllers = NSHashTable<WKUserContentController>.weakObjects()
    private weak var frontmost: WKWebView?

    /// 每次安装一个 deviceId，所有 WebView、所有域名共用 → 设备码不变。
    lazy var deviceId: String = {
        if let id = defaults.string(forKey: "rwd.deviceId") { return id }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: "rwd.deviceId")
        return id
    }()

    /// 网关第一次见到这台设备时签发。localStorage 按域名隔离，所以由 App 保管并注入。
    private var deviceToken: String? {
        get { defaults.string(forKey: "rwd.deviceToken") }
        set { defaults.set(newValue, forKey: "rwd.deviceToken") }
    }

    /// 用户同意远程排查后调用：下载一次 SDK，之后新建的 WebView 都会注入。
    func enable(completion: @escaping () -> Void) {
        URLSession.shared.dataTask(with: URL(string: gateway + "/sdk.js")!) { data, _, _ in
            DispatchQueue.main.async {
                self.sdk = data.flatMap { String(data: $0, encoding: .utf8) }
                self.controllers.allObjects.forEach(self.apply)
                completion()
            }
        }.resume()
    }

    func install(into configuration: WKWebViewConfiguration) {
        let ucc = configuration.userContentController
        controllers.add(ucc)
        ucc.addScriptMessageHandler(self, contentWorld: .page, name: "wdmcpScreenshot") // 原生截图桥
        ucc.add(self, name: "rwdState")
        apply(ucc)
    }

    private func apply(_ ucc: WKUserContentController) {
        ucc.removeAllUserScripts()
        guard let sdk else { return }
        let options: [String: Any] = [
            "deviceId": deviceId,
            "userId": userId as Any,
            "helpButton": false,          // 用 App 自己的「求助」入口
            "app": ["name": "商城", "version": "5.12.0"],
            "nativeKey": nativeKey,
            "nativeApproval": true,       // 审批 / 确认由原生弹窗
            "deviceToken": deviceToken as Any,
        ]
        let json = String(data: try! JSONSerialization.data(withJSONObject: options), encoding: .utf8)!
        let boot = sdk + """

        ;RemoteWebviewDebugger.run(\\(js(gateway)), \\(js(appKey)), \\(json));
        setInterval(function () {
          try { webkit.messageHandlers.rwdState.postMessage(RemoteWebviewDebugger.status()) } catch (e) {}
        }, 500);
        """
        // documentStart：页面脚本运行前就开始缓存 console 和网络记录
        ucc.addUserScript(WKUserScript(source: boot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    // MARK: 原生按钮

    func help() { eval("RemoteWebviewDebugger.help(true)") }
    /// takeover | handback | end
    func control(_ action: String) { eval("RemoteWebviewDebugger.nativeControl(\\(js(nativeKey)), \\(js(action)))") }
    /// 接入审批传级别（observe / interact / advanced）或 nil 拒绝；敏感操作确认传 "allow" 或 nil。
    func decide(_ requestId: String, _ value: String?) {
        eval("RemoteWebviewDebugger.nativeDecide(\\(js(nativeKey)), \\(js(requestId)), \\(value.map(js) ?? "null"))")
    }
    func track(frontmost webView: WKWebView) { frontmost = webView }
    private func eval(_ code: String) { frontmost?.evaluateJavaScript("window.RemoteWebviewDebugger && " + code) }

    // MARK: WKScriptMessageHandler

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let s = message.body as? [String: Any] else { return }
        if let token = s["deviceToken"] as? String, !token.isEmpty, token != deviceToken {
            deviceToken = token                      // 之后打开的页面（其他域名也是）都会带上
            controllers.allObjects.forEach(apply)
        }
        onPending?(s["pending"] as? [String: Any])  // {kind: attach|confirm, requestId, agent, levels, action, expiresAt}
        if message.webView == frontmost { onState?(s) } // {deviceCode, status, control, help, level, …}
    }

    /// agent 调 take_screenshot 时，SDK 通过这个桥拿真实像素。
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let webView = message.webView else { return replyHandler(nil, "no web view") }
        webView.takeSnapshot(with: nil) { image, error in
            guard let data = image?.jpegData(compressionQuality: 0.8) else {
                return replyHandler(nil, error?.localizedDescription ?? "snapshot failed")
            }
            replyHandler("data:image/jpeg;base64," + data.base64EncodedString(), nil)
        }
    }

    private func js(_ s: String) -> String {
        let data = try! JSONSerialization.data(withJSONObject: [s])
        return String(String(data: data, encoding: .utf8)!.dropFirst().dropLast())
    }
}`
}

export function kotlinNativeSnippet(gateway: string, appKey: string, allowedOrigins: string[]) {
  const rules = allowedOrigins.length ? allowedOrigins.map((o) => q(o)).join(', ') : q('*')
  return `// 参考实现（未在真机工程中编译验证），接口与 iOS 版一一对应。
// 依赖：implementation("androidx.webkit:webkit:1.12.0")
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URL
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class Rwd(private val context: Context) {
    private val gateway = ${q(gateway)}
    private val appKey = ${q(appKey)}
    private val prefs = context.getSharedPreferences("rwd", Context.MODE_PRIVATE)
    /** 只有 App 知道的密钥，不经过任何 JS 接口暴露给页面。 */
    private val nativeKey = UUID.randomUUID().toString() + UUID.randomUUID().toString()
    private var sdk: String? = null
    var userId: String? = null
    var onState: ((JSONObject) -> Unit)? = null      // 驱动原生状态条和按钮
    var onPending: ((JSONObject?) -> Unit)? = null   // 原生审批 / 确认弹窗

    /** 每次安装一个 deviceId，所有 WebView、所有域名共用。 */
    val deviceId: String = prefs.getString("deviceId", null)
        ?: UUID.randomUUID().toString().also { prefs.edit().putString("deviceId", it).apply() }

    /** 用户同意远程排查后调用一次。 */
    fun enable(onReady: () -> Unit) = thread {
        sdk = runCatching { URL("$gateway/sdk.js").readText() }.getOrNull()
        android.os.Handler(context.mainLooper).post(onReady)
    }

    /** 每个 WebView 在 loadUrl 之前调用。需要 javaScriptEnabled 和 domStorageEnabled。 */
    fun install(webView: WebView) {
        val sdk = sdk ?: return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        webView.addJavascriptInterface(ScreenshotBridge(webView), "WdmcpAndroid") // 原生截图桥
        webView.addJavascriptInterface(StateBridge(), "RwdNative")
        val options = JSONObject()
            .put("deviceId", deviceId)
            .put("userId", userId ?: JSONObject.NULL)
            .put("helpButton", false)
            .put("app", JSONObject().put("name", "商城").put("version", "5.12.0"))
            .put("nativeKey", nativeKey)
            .put("nativeApproval", true)
            .put("deviceToken", prefs.getString("deviceToken", null) ?: JSONObject.NULL)
        val boot = "$sdk\\n;RemoteWebviewDebugger.run(\${JSONObject.quote(gateway)}, \${JSONObject.quote(appKey)}, $options);" +
            "setInterval(function(){try{RwdNative.post(JSON.stringify(RemoteWebviewDebugger.status()))}catch(e){}},500);"
        WebViewCompat.addDocumentStartJavaScript(webView, boot, setOf(${rules}))
    }

    // 原生按钮：takeover | handback | end；审批传级别或 null，确认传 "allow" 或 null
    fun help(webView: WebView) = eval(webView, "RemoteWebviewDebugger.help(true)")
    fun control(webView: WebView, action: String) =
        eval(webView, "RemoteWebviewDebugger.nativeControl(\${JSONObject.quote(nativeKey)}, \${JSONObject.quote(action)})")
    fun decide(webView: WebView, requestId: String, value: String?) = eval(webView,
        "RemoteWebviewDebugger.nativeDecide(\${JSONObject.quote(nativeKey)}, \${JSONObject.quote(requestId)}, " +
            (value?.let { JSONObject.quote(it) } ?: "null") + ")")
    private fun eval(webView: WebView, code: String) =
        webView.evaluateJavascript("window.RemoteWebviewDebugger && $code", null)

    inner class StateBridge {
        @JavascriptInterface
        fun post(json: String) {
            val s = JSONObject(json)
            val token = s.optString("deviceToken")
            if (token.isNotEmpty() && token != prefs.getString("deviceToken", null)) {
                prefs.edit().putString("deviceToken", token).apply() // 之后新建的 WebView 会带上
            }
            android.os.Handler(context.mainLooper).post {
                onPending?.invoke(s.optJSONObject("pending"))
                onState?.invoke(s)
            }
        }
    }

    /** agent 调 take_screenshot 时 SDK 调 window.WdmcpAndroid.screenshot()，返回 JPEG data URL。 */
    class ScreenshotBridge(private val webView: WebView) {
        @JavascriptInterface
        fun screenshot(): String? {
            var result: String? = null
            val done = CountDownLatch(1)
            webView.post {
                runCatching {
                    val bitmap = Bitmap.createBitmap(webView.width, webView.height, Bitmap.Config.ARGB_8888)
                    webView.draw(Canvas(bitmap))
                    val out = ByteArrayOutputStream()
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 80, out)
                    result = "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                }
                done.countDown()
            }
            done.await(3, TimeUnit.SECONDS)
            return result
        }
    }
}`
}

export function cursorMcpConfig(gateway: string, key: string) {
  return JSON.stringify({ mcpServers: { rwd: { url: `${gateway}/mcp`, headers: { Authorization: `Bearer ${key}` } } } }, null, 2)
}

/** For clients that only speak stdio (e.g. Claude Desktop): the local `rwd mcp` bridge. */
export function stdioMcpConfig(gateway: string, key: string) {
  return JSON.stringify(
    { mcpServers: { rwd: { command: 'rwd', args: ['mcp', '--gateway', gateway], env: { RWD_API_KEY: key } } } },
    null,
    2,
  )
}

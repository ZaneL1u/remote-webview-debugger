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

package in.kaamsetu.app;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private int lastTopDp = 0;
    private int lastBottomDp = 0;
    private int lastLeftDp = 0;
    private int lastRightDp = 0;
    private int lastImeDp = 0;
    private boolean lastImeVisible = false;
    private boolean hasMeasuredInsets = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureSessionPlugin.class);
        registerPlugin(SystemInsetsPlugin.class);
        super.onCreate(savedInstanceState);

        configureEdgeToEdgeWindow();

        final View rootView = getInsetsRootView();
        ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, insets) -> {
            updateAndDispatchInsets(insets);
            return ViewCompat.onApplyWindowInsets(v, insets);
        });

        if (this.bridge != null) {
            this.bridge.addWebViewListener(new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    super.onPageLoaded(webView);
                    View currentRoot = getInsetsRootView();
                    WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(currentRoot);
                    if (rootInsets != null) {
                        updateAndDispatchInsets(rootInsets);
                    } else if (hasMeasuredInsets) {
                        injectCssInsets();
                    }
                    ViewCompat.requestApplyInsets(currentRoot);
                }
            });
        }

        ViewCompat.requestApplyInsets(rootView);
    }

    @Override
    public void onResume() {
        super.onResume();
        configureEdgeToEdgeWindow();
        View rootView = getInsetsRootView();
        WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(rootView);
        if (rootInsets != null) {
            updateAndDispatchInsets(rootInsets);
        } else if (hasMeasuredInsets) {
            injectCssInsets();
        }
        ViewCompat.requestApplyInsets(rootView);
    }

    private View getInsetsRootView() {
        View content = findViewById(android.R.id.content);
        return content != null ? content : getWindow().getDecorView();
    }

    @SuppressWarnings("deprecation")
    private void configureEdgeToEdgeWindow() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            window.setAttributes(lp);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }

        View decorView = window.getDecorView();
        WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, decorView);
        controller.show(WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.navigationBars());
        controller.setAppearanceLightStatusBars(true);
        controller.setAppearanceLightNavigationBars(true);
    }

    private void updateAndDispatchInsets(WindowInsetsCompat insets) {
        int safeMask = WindowInsetsCompat.Type.statusBars()
            | WindowInsetsCompat.Type.displayCutout()
            | WindowInsetsCompat.Type.navigationBars();
        Insets safeBars = insets.getInsets(safeMask);
        Insets imeInsets = insets.getInsets(WindowInsetsCompat.Type.ime());
        Insets navInsets = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
        boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime());
        int imeExtraPx = imeVisible ? Math.max(0, imeInsets.bottom - navInsets.bottom) : 0;

        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) {
            density = 1f;
        }

        lastTopDp = (int) Math.ceil(safeBars.top / (double) density);
        lastBottomDp = (int) Math.ceil(safeBars.bottom / (double) density);
        lastLeftDp = (int) Math.ceil(safeBars.left / (double) density);
        lastRightDp = (int) Math.ceil(safeBars.right / (double) density);
        lastImeDp = (int) Math.ceil(imeExtraPx / (double) density);
        lastImeVisible = imeVisible;
        hasMeasuredInsets = true;

        SystemInsetsPlugin.updateCachedInsets(
            lastTopDp,
            lastBottomDp,
            lastLeftDp,
            lastRightDp,
            lastImeDp,
            lastImeVisible
        );

        injectCssInsets();
    }

    private void injectCssInsets() {
        if (this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }
        final WebView webView = this.bridge.getWebView();
        final String js =
            "(function(){" +
            "var r=document.documentElement;" +
            "if(!r)return;" +
            "r.style.setProperty('--app-safe-top','" + lastTopDp + "px');" +
            "r.style.setProperty('--app-safe-bottom','" + lastBottomDp + "px');" +
            "r.style.setProperty('--app-safe-left','" + lastLeftDp + "px');" +
            "r.style.setProperty('--app-safe-right','" + lastRightDp + "px');" +
            "r.style.setProperty('--native-ime-bottom','" + lastImeDp + "px');" +
            "window.__KAAMSETU_INSETS__={top:" + lastTopDp + ",bottom:" + lastBottomDp + ",left:" + lastLeftDp + ",right:" + lastRightDp + ",imeBottom:" + lastImeDp + ",imeVisible:" + lastImeVisible + ",initialized:true};" +
            "window.dispatchEvent(new CustomEvent('kaamsetu:insets',{detail:window.__KAAMSETU_INSETS__}));" +
            "})();";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}

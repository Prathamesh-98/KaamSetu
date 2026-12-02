package in.kaamsetu.app;

import android.view.View;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SystemInsets")
public class SystemInsetsPlugin extends Plugin {

    private static volatile int sTopDp = 0;
    private static volatile int sBottomDp = 0;
    private static volatile int sLeftDp = 0;
    private static volatile int sRightDp = 0;
    private static volatile int sImeBottomDp = 0;
    private static volatile boolean sImeVisible = false;
    private static volatile boolean sInitialized = false;

    public static void updateCachedInsets(
        int topDp,
        int bottomDp,
        int leftDp,
        int rightDp,
        int imeBottomDp,
        boolean imeVisible
    ) {
        sTopDp = Math.max(0, topDp);
        sBottomDp = Math.max(0, bottomDp);
        sLeftDp = Math.max(0, leftDp);
        sRightDp = Math.max(0, rightDp);
        sImeBottomDp = Math.max(0, imeBottomDp);
        sImeVisible = imeVisible;
        sInitialized = true;
    }

    @PluginMethod
    public void getInsets(PluginCall call) {
        if (!sInitialized && getActivity() != null) {
            View rootView = getActivity().findViewById(android.R.id.content);
            if (rootView == null) {
                rootView = getActivity().getWindow().getDecorView();
            }
            WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(rootView);
            if (rootInsets != null) {
                float density = getActivity().getResources().getDisplayMetrics().density;
                int safeMask = WindowInsetsCompat.Type.statusBars()
                    | WindowInsetsCompat.Type.displayCutout()
                    | WindowInsetsCompat.Type.navigationBars();
                Insets safe = rootInsets.getInsets(safeMask);
                Insets ime = rootInsets.getInsets(WindowInsetsCompat.Type.ime());
                Insets nav = rootInsets.getInsets(WindowInsetsCompat.Type.navigationBars());
                boolean imeVisible = rootInsets.isVisible(WindowInsetsCompat.Type.ime());
                int imeExtraPx = Math.max(0, ime.bottom - nav.bottom);

                updateCachedInsets(
                    (int) Math.ceil(safe.top / (double) density),
                    (int) Math.ceil(safe.bottom / (double) density),
                    (int) Math.ceil(safe.left / (double) density),
                    (int) Math.ceil(safe.right / (double) density),
                    (int) Math.ceil(imeExtraPx / (double) density),
                    imeVisible
                );
            }
        }

        JSObject ret = new JSObject();
        ret.put("top", sTopDp);
        ret.put("bottom", sBottomDp);
        ret.put("left", sLeftDp);
        ret.put("right", sRightDp);
        ret.put("imeBottom", sImeBottomDp);
        ret.put("imeVisible", sImeVisible);
        ret.put("initialized", sInitialized);
        call.resolve(ret);
    }
}

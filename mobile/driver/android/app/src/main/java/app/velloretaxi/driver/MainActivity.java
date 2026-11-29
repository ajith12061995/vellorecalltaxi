package app.velloretaxi.driver;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    /* DutyService opened the app again after it was swiped away / killed while the driver is ON: once the page is running
       again (RideOverlay.ready()) — or at the latest after 15 s — the app goes back behind whatever the driver was using. */
    private boolean reopened = false;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final Runnable back = this::backIfReopened;

    /* 1.0.31: only while the driver is ON, and never once the person has opened or touched the app themselves.
       Owner's 29 Nov recording: the app went behind the home screen by itself while the OTP "Allow" popup was up. */
    private static void D(String e) { app.velloretaxi.auth.DiagLog.add(e); }

    @Override
    public boolean moveTaskToBack(boolean nonRoot) { D("act.moveTaskToBack from " + caller()); return super.moveTaskToBack(nonRoot); }

    private static String caller() {
        StackTraceElement[] st = new Throwable().getStackTrace(); StringBuilder b = new StringBuilder();
        for (int i = 2; i < Math.min(st.length, 7); i++) b.append(st[i].getClassName().replaceAll(".*\\.", "")).append('.').append(st[i].getMethodName()).append(':').append(st[i].getLineNumber()).append(' ');
        return b.toString();
    }

    @Override public void onStart() { super.onStart(); D("act.start"); }
    @Override public void onPause() { super.onPause(); D("act.pause finishing=" + isFinishing()); }
    @Override public void onStop() { super.onStop(); D("act.stop finishing=" + isFinishing() + " changingConfig=" + isChangingConfigurations()); }
    @Override public void onDestroy() { D("act.destroy finishing=" + isFinishing() + " changingConfig=" + isChangingConfigurations()); super.onDestroy(); }
    @Override public void onSaveInstanceState(android.os.Bundle o) { super.onSaveInstanceState(o); D("act.saveState"); }
    @Override public void onUserLeaveHint() { super.onUserLeaveHint(); D("act.userLeaveHint (home/recents pressed or another app opened)"); }
    @Override public void onWindowFocusChanged(boolean f) { super.onWindowFocusChanged(f); D("act.focus " + f); }
    @Override public void onActivityResult(int rq, int rc, Intent data) { D("act.activityResult rq=" + rq + " rc=" + rc + " data=" + (data != null)); super.onActivityResult(rq, rc, data); }
    @Override public void finish() { D("act.finish from " + caller()); super.finish(); }

    void backIfReopened() { runOnUiThread(() -> { if (reopened && DutyService.isOn(this)) { reopened = false; h.removeCallbacks(back); moveTaskToBack(true); } else userHere(); }); }

    private void userHere() { reopened = false; h.removeCallbacks(back); }

    private void readIntent(Intent i) {
        if (i != null && i.getBooleanExtra(DutyService.EXTRA_BG, false)) { reopened = true; i.removeExtra(DutyService.EXTRA_BG); h.removeCallbacks(back); h.postDelayed(back, 15000); }
        else if (i != null) userHere();   // opened by the person (app icon, notification): stay in front
    }

    @Override
    public void onUserInteraction() { super.onUserInteraction(); if (reopened) userHere(); }

    @Override
    protected void onNewIntent(Intent intent) { super.onNewIntent(intent); D("act.newIntent bg=" + (intent != null && intent.getBooleanExtra(DutyService.EXTRA_BG, false)) + " action=" + (intent == null ? null : intent.getAction())); readIntent(intent); }

    @Override
    public void onResume() { super.onResume(); D("act.resume reopened=" + reopened + " dutyOn=" + DutyService.isOn(this)); if (!reopened) InAppUpdate.check(this, false); }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(app.velloretaxi.auth.VctAuthPlugin.class);   // 2-tap login (mobile/shared/vctauth)
        registerPlugin(SmsOtpPlugin.class);   // OTP from the SMS after the person taps Allow (see SmsOtpPlugin)
        registerPlugin(RideOverlayPlugin.class); // ride card + ringtone over other apps while online (see RideOverlayPlugin)
        app.velloretaxi.auth.DiagLog.add(this, "act.create restored=" + (savedInstanceState != null) + " bg=" + (getIntent() != null && getIntent().getBooleanExtra(DutyService.EXTRA_BG, false))
            + " dutyOn=" + DutyService.isOn(this) + " sdk=" + android.os.Build.VERSION.SDK_INT + " " + android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL);
        app.velloretaxi.auth.DiagLog.exitReasons(this);
        app.velloretaxi.auth.DiagLog.installCrashHook(this);
        super.onCreate(savedInstanceState);
        readIntent(getIntent());
        InAppUpdate.check(this, true);   // 1.0.22: a newer version on Google Play → its Update screen at once
        /* Back on the first screen used to close the app: the page stopped, the floating icon went away and no ride
           could reach the driver until the app was opened again (owner's 26 Nov recording). Now Back steps back inside
           the page while it can, and otherwise sends the app to the background like Home, so it keeps running. */
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView w = getBridge() != null ? getBridge().getWebView() : null;
                D("act.backPressed canGoBack=" + (w != null && w.canGoBack()));
                if (w != null && w.canGoBack()) w.goBack(); else moveTaskToBack(true);
            }
        });
    }
}

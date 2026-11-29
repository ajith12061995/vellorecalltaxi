package app.velloretaxi.driver;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.phone.SmsRetriever;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Status;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads the sign-in OTP from the SMS with Google's SMS User Consent API: Android shows the message and asks
 * "Allow Vellore Taxi to read this message?". Only after Allow does the app get that ONE message; it needs no SMS
 * permission and reads nothing else. start() resolves {code:"123456"} or {code:null} (denied, timeout after 5 minutes,
 * no 6-digit code in the message). Called from the web page through the Capacitor bridge: SmsOtp.start / SmsOtp.stop.
 */
@CapacitorPlugin(name = "SmsOtp")
public class SmsOtpPlugin extends Plugin {
    private static final Pattern CODE = Pattern.compile("(?<!\\d)(\\d{6})(?!\\d)");
    private PluginCall pending;
    private BroadcastReceiver receiver;

    /* 1.0.32: some phones push the app behind the home screen when the consent popup opens and reload it afterwards
       (owner's 29 Nov recording): the code from "Allow" is kept here for 5 minutes so the reloaded page can take it (last()). */
    private static final String PREFS = "vct_smsotp";
    private void keep(String code) {
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("code", code).putLong("at", System.currentTimeMillis()).apply();
    }

    @PluginMethod
    public void last(PluginCall call) {
        android.content.SharedPreferences sp = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String code = sp.getString("code", null);
        long age = System.currentTimeMillis() - sp.getLong("at", 0);
        sp.edit().clear().apply();                       // one use only
        JSObject r = new JSObject();
        r.put("code", code != null && age >= 0 && age < 5 * 60 * 1000 ? code : JSObject.NULL);
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        app.velloretaxi.auth.DiagLog.add(getContext(), "consent.start");
        finish(null);               // a new start replaces an older one (e.g. "resend OTP")
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        pending = call;
        bridge.saveCall(call);
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!SmsRetriever.SMS_RETRIEVED_ACTION.equals(intent.getAction())) return;
                app.velloretaxi.auth.DiagLog.add(context, "consent.broadcast");
                Bundle extras = intent.getExtras();
                Status status = extras == null ? null : (Status) extras.get(SmsRetriever.EXTRA_STATUS);
                if (status == null || status.getStatusCode() != CommonStatusCodes.SUCCESS) {   // TIMEOUT etc.
                    app.velloretaxi.auth.DiagLog.add(context, "consent.not-success status=" + (status == null ? "null" : status.getStatusCode() + " " + status.getStatusMessage())
                        + " keys=" + (extras == null ? "-" : extras.keySet()));
                    finish(null); return;
                }
                Intent consent = extras.getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT);
                app.velloretaxi.auth.DiagLog.add(context, "consent.intent present=" + (consent != null) + " flags=0x" + (consent == null ? "-" : Integer.toHexString(consent.getFlags()))
                    + " pending=" + (pending != null));
                // only launch Google Play services' own consent screen (no intent redirection)
                ComponentName target = consent == null ? null : consent.resolveActivity(getContext().getPackageManager());
                if (target == null || !"com.google.android.gms".equals(target.getPackageName())
                        || (consent.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) != 0) {
                    finish(null); return;
                }
                if (pending == null) return;
                unregister();
                // 1.0.33: open Google's popup INSIDE our task. With "new task" flags Android puts our app behind the home screen
                // (owner's 29 Nov recordings: screen went black, popup over the home screen) and cancels the result at once.
                consent.removeFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_MULTIPLE_TASK | Intent.FLAG_ACTIVITY_NEW_DOCUMENT);
                try { startActivityForResult(pending, consent, "onConsent"); app.velloretaxi.auth.DiagLog.add(context, "consent.launched"); }
                catch (Exception e) { app.velloretaxi.auth.DiagLog.add(context, "consent.launch-failed " + e); finish(null); }
            }
        };
        IntentFilter filter = new IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION);
        ContextCompat.registerReceiver(getContext(), receiver, filter, SmsRetriever.SEND_PERMISSION, null, ContextCompat.RECEIVER_EXPORTED);
        SmsRetriever.getClient(getContext()).startSmsUserConsent(null)
            .addOnFailureListener(e -> finish(null));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        finish(null);
        call.resolve();
    }

    @ActivityCallback
    private void onConsent(PluginCall call, ActivityResult result) {
        app.velloretaxi.auth.DiagLog.add(getContext(), "consent.result code=" + result.getResultCode() + " data=" + (result.getData() != null) + " call=" + (call != null) + " pending=" + (pending != null));
        String code = null;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            String msg = result.getData().getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE);
            if (msg != null) { Matcher m = CODE.matcher(msg); if (m.find()) code = m.group(1); }
        }
        if (code != null) keep(code);
        if (call != null && call != pending) { resolveCall(call, code); }
        finish(code);
    }

    private void resolveCall(PluginCall call, String code) {
        JSObject r = new JSObject();
        r.put("code", code == null ? JSObject.NULL : code);
        call.resolve(r);
        bridge.releaseCall(call);
    }

    private void finish(String code) {
        unregister();
        PluginCall c = pending;
        pending = null;
        if (c != null) resolveCall(c, code);
    }

    private void unregister() {
        if (receiver != null) {
            try { getContext().unregisterReceiver(receiver); } catch (Exception ignored) { }
            receiver = null;
        }
    }

    @Override
    protected void handleOnDestroy() { app.velloretaxi.auth.DiagLog.add(getContext(), "consent.plugin-destroy pending=" + (pending != null)); finish(null); }
}

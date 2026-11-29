package app.velloretaxi.auth;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.os.Build;
import android.os.Process;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 1.0.34 diagnostic log (owner's 29 Nov login bug): native events with time and process id, kept in the app's own
 * files (max ~40 KB). No SMS text, no codes, no phone numbers — only what happened and when. The page uploads it
 * (VctAuth.diag) so the cause can be read without a cable.
 */
public final class DiagLog {
    private static final String FILE = "vct-diag.txt";
    private static final int MAX = 40 * 1024;
    private static Context app;

    private DiagLog() { }

    public static synchronized void add(Context c, String ev) {
        try {
            if (c != null && app == null) app = c.getApplicationContext();
            if (app == null) return;
            String line = new SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US).format(new Date()) + " p" + Process.myPid() + " " + ev + "\n";
            Log.i("VctDiag", ev);
            File f = new File(app.getFilesDir(), FILE);
            if (f.length() > MAX) {   // keep the newest half
                byte[] all = new byte[(int) f.length()];
                try (RandomAccessFile r = new RandomAccessFile(f, "r")) { r.readFully(all); }
                int from = all.length / 2; while (from < all.length && all[from] != '\n') from++;
                try (FileOutputStream o = new FileOutputStream(f, false)) { o.write(all, Math.min(from + 1, all.length), all.length - Math.min(from + 1, all.length)); }
            }
            try (FileOutputStream o = new FileOutputStream(f, true)) { o.write(line.getBytes(StandardCharsets.UTF_8)); }
        } catch (Exception e) { Log.w("VctDiag", "write", e); }
    }

    public static void add(String ev) { add(null, ev); }

    public static synchronized String read(Context c) {
        try {
            File f = new File(c.getApplicationContext().getFilesDir(), FILE);
            if (!f.exists()) return "";
            byte[] all = new byte[(int) f.length()];
            try (RandomAccessFile r = new RandomAccessFile(f, "r")) { r.readFully(all); }
            return new String(all, StandardCharsets.UTF_8);
        } catch (Exception e) { return "read-failed " + e; }
    }

    /** Why did Android end this app's earlier processes? (Android 11+: low memory, killed by the system/OEM, crash, user) */
    public static void exitReasons(Context c) {
        if (Build.VERSION.SDK_INT < 30) { add(c, "exit-reasons: Android " + Build.VERSION.SDK_INT + " (needs 11+)"); return; }
        try {
            ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
            List<ApplicationExitInfo> l = am.getHistoricalProcessExitReasons(c.getPackageName(), 0, 4);
            for (ApplicationExitInfo x : l) {
                add(c, "exit pid=" + x.getPid() + " at=" + new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(new Date(x.getTimestamp()))
                    + " reason=" + x.getReason() + " sub=" + subReason(x) + " importance=" + x.getImportance()
                    + " pss=" + x.getPss() + " desc=" + x.getDescription());
            }
        } catch (Exception e) { add(c, "exit-reasons failed " + e); }
    }

    private static String subReason(ApplicationExitInfo x) {
        try { return String.valueOf(ApplicationExitInfo.class.getMethod("getSubReason").invoke(x)); } catch (Exception e) { return "?"; }
    }

    /** 1.0.35: a Java crash (exit reason 4 on the owner's phone) is written here with its full stack trace before the app dies */
    private static boolean crashHook = false;
    public static synchronized void installCrashHook(Context c) {
        if (crashHook) return; crashHook = true;
        if (c != null && app == null) app = c.getApplicationContext();
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                java.io.StringWriter sw = new java.io.StringWriter(); e.printStackTrace(new java.io.PrintWriter(sw));
                String tr = sw.toString(); if (tr.length() > 6000) tr = tr.substring(0, 6000);
                add(null, "CRASH thread=" + t.getName() + " " + tr.replace('\n', '|').replace('\t', ' '));
            } catch (Throwable ignored) { }
            if (prev != null) prev.uncaughtException(t, e);
        });
    }

    public static synchronized void clear(Context c) {
        try { new File(c.getApplicationContext().getFilesDir(), FILE).delete(); } catch (Exception ignored) { }
    }
}

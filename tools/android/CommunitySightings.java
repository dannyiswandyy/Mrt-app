package sg.mrttracker.app;

import android.app.Activity;
import android.content.SharedPreferences;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONObject;
import org.json.JSONArray;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.RejectedExecutionException;

/** Public release. Origin-scoped native HTTPS; no remote scripts or privileged database keys. */
final class CommunitySightings {
    private static final String ORIGIN = "https://sg.mrttracker.app";
    private static final String API = "https://rmkcqfidjipwfgamoiig.supabase.co";
    private static final String KEY = "sb_publishable_JQKfXf-no7GlmF6FWDyYsw_lWLdOQcl";
    private static final String TABLE = "/rest/v1/mrt_community_sightings";
    private final SharedPreferences prefs;
    // Separate bounded lanes: auth/upload cannot block the public feed or compete with map/timetable jobs.
    private static final ExecutorService READS = new ThreadPoolExecutor(2, 2, 30L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(8));
    private static final ExecutorService LOCAL = java.util.concurrent.Executors.newSingleThreadExecutor();
    private static final ExecutorService WRITES = new ThreadPoolExecutor(1, 1, 30L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(4));

    private CommunitySightings(Activity a) { prefs = a.getSharedPreferences("community_public", Activity.MODE_PRIVATE); }

    static void install(Activity a, WebView web, ExecutorService pool) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        CommunitySightings service = new CommunitySightings(a);
        WebViewCompat.addWebMessageListener(web, "MrtCommunityNative", Collections.singleton(ORIGIN),
            (view, message, origin, mainFrame, reply) -> {
                if (!mainFrame || !ORIGIN.equals(origin.toString()) || !MainActivity.isAppPage(view.getUrl())) return;
                final String raw = message.getData();
                if (raw == null || raw.length() > 131072) return;
                try {
                    JSONObject req = new JSONObject(raw);
                    String id = req.optString("id");
                    if (!id.matches("[0-9]{1,12}")) return;
                    String op = req.optString("op");
                    boolean local = op.equals("outbox-load") || op.equals("outbox-save");
                    if (!local && raw.length() > 4096) return;
                    if (!local && !op.equals("feed") && !op.equals("submit") && !op.equals("deployment-feed") && !op.equals("deployment-submit")) return;
                    ExecutorService lane = local ? LOCAL : op.endsWith("submit") ? WRITES : READS;
                    try { lane.execute(() -> {
                        JSONObject result = new JSONObject();
                        try {
                            result.put("id", id);
                            result.put("data", op.equals("outbox-load") ? service.loadOutbox() : op.equals("outbox-save") ? service.saveOutbox(req.getJSONObject("payload")) : op.equals("feed") ? service.feed() : op.equals("deployment-feed") ? service.deploymentFeed() : op.equals("deployment-submit") ? service.deploymentSubmit(req.getJSONObject("payload")) : service.submit(req.getJSONObject("payload")));
                            result.put("ok", true);
                        } catch (Exception e) {
                            try { result.put("ok", false); result.put("error", e instanceof ApiError || e instanceof TransportError ? e.getMessage() : op + " · " + e.getClass().getSimpleName()); } catch (Exception ignored) {}
                        }
                        deliver(a, view, reply, result);
                    }); } catch (RejectedExecutionException e) {
                        deliver(a, view, reply, new JSONObject().put("id", id).put("ok", false).put("error", op + " · connection busy; retry"));
                    }
                } catch (Exception ignored) {}
            });
    }

    private static void deliver(Activity a, WebView view, androidx.webkit.JavaScriptReplyProxy reply, JSONObject result) {
        a.runOnUiThread(() -> {
            if (a.isDestroyed() || !MainActivity.isAppPage(view.getUrl())) return;
            // Deliver directly to the current origin-scoped page; old WebViews can use the original reply channel.
            try {
                view.evaluateJavascript("typeof window.mrtCommunityNativeResult === 'function' ? window.mrtCommunityNativeResult(" + JSONObject.quote(result.toString()) + ") : false", value -> {
                    if (!"true".equals(value) && !a.isDestroyed() && MainActivity.isAppPage(view.getUrl())) try { reply.postMessage(result.toString()); } catch (Exception ignored) {}
                });
            } catch (Exception e) { try { reply.postMessage(result.toString()); } catch (Exception ignored) {} }
        });
    }

    static void inject(Activity a, WebView view) {
        try (InputStream in = a.getAssets().open("community-native.js")) {
            view.evaluateJavascript(read(in, 256000), null);
        } catch (Exception e) { android.util.Log.w("CommunitySightings", "Local community UI unavailable"); }
    }

    private static final String OUTBOX = "community_outbox_v2";
    private JSONObject loadOutbox() throws Exception {
        String saved = prefs.getString(OUTBOX, "");
        return saved.isEmpty() ? new JSONObject() : new JSONObject(saved);
    }
    private JSONObject saveOutbox(JSONObject snapshot) throws Exception {
        String value = snapshot.toString();
        if (value.length() > 120000 || !snapshot.has("auto") || !snapshot.has("revision")) throw new IllegalArgumentException("Invalid outbox");
        // This is private app storage, never a network request. Commit before acknowledging.
        if (!prefs.edit().putString(OUTBOX, value).putBoolean("community_auto_share", snapshot.getBoolean("auto")).commit()) throw new java.io.IOException("Outbox storage unavailable");
        return new JSONObject().put("saved", true);
    }

    private static String read(InputStream in, int max) throws Exception {
        if (in == null) return "";
        try (InputStream source = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096]; int n;
            while ((n = source.read(buf)) != -1) {
                if (out.size() + n > max) throw new java.io.IOException("Response too large");
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static final class ApiError extends Exception {
        final int code;
        ApiError(int code, String message) { super(message); this.code = code; }
    }

    private static final class TransportError extends Exception {
        TransportError(String stage, Exception e) { super(stage + " · " + e.getClass().getSimpleName()); }
    }
    private static String stage(String path, JSONObject body) {
        if (path.startsWith("/auth/v1/signup")) return "Guest sign-in";
        if (path.startsWith("/auth/v1/token")) return "Guest session refresh";
        if (path.startsWith(TABLE)) return body == null ? "Sightings feed" : "Sighting upload";
        return body == null ? "Deployment feed" : "Deployment upload";
    }
    private String request(String path, String token, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(API + path).openConnection();
        try {
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(10000); c.setReadTimeout(12000);
            c.setRequestProperty("apikey", KEY);
            c.setRequestProperty("Accept", "application/json");
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                c.setRequestMethod("POST"); c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                if (path.startsWith("/rest/v1/")) c.setRequestProperty("Prefer", "return=minimal");
                c.setRequestProperty("Connection", "close");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setFixedLengthStreamingMode(bytes.length);
                try (java.io.OutputStream out = c.getOutputStream()) { out.write(bytes); }
            }
            int status = c.getResponseCode();
            String response = read(status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream(), 512000);
            if (status < 200 || status >= 300) {
                String detail = "";
                try { JSONObject err = new JSONObject(response); detail = err.optString("message", err.optString("msg", err.optString("error_description"))); } catch (Exception ignored) {}
                if (detail.length() > 140) detail = detail.substring(0, 140);
                throw new ApiError(status, stage(path, body) + " · HTTP " + status + (detail.isEmpty() ? "" : " · " + detail));
            }
            return response;
        } catch (java.io.IOException e) { throw new TransportError(stage(path, body), e); }
        finally { c.disconnect(); }
    }

    private JSONArray feed() throws Exception {
        return new JSONArray(request(TABLE + "?select=id,line_code,station_code,trainset,model,trn,direction,observed_at,status&order=observed_at.desc&limit=150", null, null));
    }

    private JSONArray deploymentFeed() throws Exception {
        return new JSONArray(request("/rest/v1/mrt_community_deployment?select=id,line_code,trn,service_day,duty_start,status,reported_at&order=reported_at.desc&limit=1000", null, null));
    }
    private synchronized JSONObject deploymentSubmit(JSONObject input) throws Exception {
        JSONObject p=new JSONObject(); for(String k:new String[]{"line_code","trn","service_day","status"}) p.put(k,input.getString(k)); p.put("duty_start",input.getInt("duty_start"));
        String path="/rest/v1/mrt_community_deployment",token=session(false);
        try { request(path,token,p); } catch(ApiError e){ if(e.code!=401)throw e;request(path,session(true),p); }
        return new JSONObject().put("submitted",true);
    }
    private String session(boolean forceRefresh) throws Exception {
        String token = prefs.getString("access", "");
        String refresh = prefs.getString("refresh", "");
        if (!forceRefresh && !token.isEmpty() && prefs.getLong("expires", 0) > System.currentTimeMillis()/1000 + 60) return token;
        JSONObject result = null;
        if (!refresh.isEmpty()) {
            try {
                result = new JSONObject(request("/auth/v1/token?grant_type=refresh_token", null, new JSONObject().put("refresh_token", refresh)));
            } catch (ApiError e) {
                if (e.code != 400 && e.code != 401) throw e;
                prefs.edit().remove("access").remove("refresh").remove("expires").apply();
            }
        }
        if (result == null) result = new JSONObject(request("/auth/v1/signup", null, new JSONObject()));
        token = result.getString("access_token");
        prefs.edit().putString("access", token).putString("refresh", result.getString("refresh_token"))
            .putLong("expires", result.optLong("expires_at", System.currentTimeMillis()/1000 + result.optLong("expires_in", 3600))).apply();
        return token;
    }

    private synchronized JSONObject submit(JSONObject input) throws Exception {
        if (!prefs.getBoolean("community_auto_share", true)) throw new ApiError(403, "Automatic sharing disabled");
        JSONObject p = new JSONObject();
        String id = input.optString("id", "");
        if (!id.isEmpty()) {
            if (!id.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}")) throw new ApiError(400, "Invalid submission ID");
            p.put("id", id);
        }
        for (String k : new String[]{"line_code","station_code","trainset","observed_at"}) p.put(k, input.getString(k));
        for (String k : new String[]{"model","trn","direction"}) p.put(k, input.isNull(k) ? JSONObject.NULL : input.getString(k));
        String token = session(false);
        try {
            try { request(TABLE, token, p); }
            catch (ApiError e) { if (e.code != 401) throw e; request(TABLE, session(true), p); }
        } catch (ApiError e) {
            // A replay can fail the existing rate/duplicate trigger before reaching the UUID
            // primary key. Look up that exact ID, not the capped public feed.
            if (id.isEmpty() || !receiptMatches(p)) throw e;
        }
        return new JSONObject().put("submitted", true);
    }
    private boolean receiptMatches(JSONObject p) throws Exception {
        String path = TABLE + "?select=id,line_code,station_code,trainset,model,trn,direction&limit=1&id=eq."
            + android.net.Uri.encode(p.getString("id")) + "&observed_at=eq." + android.net.Uri.encode(p.getString("observed_at"));
        JSONArray rows = new JSONArray(request(path, null, null));
        if (rows.length() != 1) return false;
        JSONObject row = rows.getJSONObject(0);
        for (String k : new String[]{"id","line_code","station_code","trainset","model","trn","direction"})
            if (!java.util.Objects.equals(row.opt(k), p.opt(k))) return false;
        return true;
    }
}

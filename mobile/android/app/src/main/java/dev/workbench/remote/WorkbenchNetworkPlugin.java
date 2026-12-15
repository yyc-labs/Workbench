package dev.workbench.remote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

@CapacitorPlugin(
        name = "WorkbenchNetwork",
        permissions = {
                @Permission(alias = "localNetwork", strings = { "android.permission.ACCESS_LOCAL_NETWORK" }),
                @Permission(alias = "camera", strings = { "android.permission.CAMERA" })
        }
)
public class WorkbenchNetworkPlugin extends Plugin {
    private static final String DEVICE_KEY_ALIAS = "workbench_remote_device_key";
    private static final String DB_KEY_ALIAS = "workbench_remote_db_key";
    private static final String PREFS = "workbench_remote_secure";
    private static final String DB_NAME = "workbench_remote";
    private static final int ANDROID_17_API = 37;

    private OkHttpClient httpClient;
    private volatile WebSocket socket;
    private boolean scanInProgress = false;

    @PluginMethod
    public void connect(PluginCall call) {
        if (Build.VERSION.SDK_INT >= ANDROID_17_API) {
            PermissionState state = getPermissionState("localNetwork");
            if (state != PermissionState.GRANTED) {
                requestPermissionForAlias("localNetwork", call, "localNetworkCallback");
                return;
            }
        }
        openSocket(call);
    }

    @PermissionCallback
    private void localNetworkCallback(PluginCall call) {
        if (Build.VERSION.SDK_INT >= ANDROID_17_API && getPermissionState("localNetwork") != PermissionState.GRANTED) {
            call.reject("LOCAL_NETWORK_PERMISSION_DENIED");
            return;
        }
        openSocket(call);
    }

    private void openSocket(PluginCall call) {
        String url = call.getString("url");
        String spkiSha256 = call.getString("spkiSha256");
        if (url == null || spkiSha256 == null) {
            call.reject("Missing connect parameters.");
            return;
        }
        try {
            // 先摘掉旧引用再关闭：旧 socket 的回调据此识别自己已过期，不会误清新连接。
            WebSocket previous = socket;
            socket = null;
            if (previous != null) {
                previous.close(1000, "reconnect");
            }
            X509TrustManager trustManager = pinnedTrustManager(spkiSha256);
            SSLContext sslContext = SSLContext.getInstance("TLS");
            sslContext.init(null, new TrustManager[] { trustManager }, new SecureRandom());
            httpClient = new OkHttpClient.Builder()
                    .sslSocketFactory(sslContext.getSocketFactory(), trustManager)
                    .connectTimeout(10, TimeUnit.SECONDS)
                    .pingInterval(30, TimeUnit.SECONDS)
                    .build();
            Request request = new Request.Builder().url(url).build();
            AtomicBoolean settled = new AtomicBoolean(false);
            socket = httpClient.newWebSocket(request, new WebSocketListener() {
                @Override
                public void onOpen(@NonNull WebSocket webSocket, @NonNull Response response) {
                    if (!settled.compareAndSet(false, true)) return;
                    JSObject result = new JSObject();
                    result.put("sessionId", "");
                    call.resolve(result);
                }

                @Override
                public void onMessage(@NonNull WebSocket webSocket, @NonNull String text) {
                    if (socket != webSocket) return;
                    JSObject payload = new JSObject();
                    payload.put("frame", text);
                    notifyListeners("message", payload);
                }

                @Override
                public void onClosed(@NonNull WebSocket webSocket, int code, @NonNull String reason) {
                    if (socket != webSocket) return;
                    socket = null;
                    JSObject payload = new JSObject();
                    payload.put("code", code);
                    payload.put("reason", reason);
                    notifyListeners("closed", payload);
                }

                @Override
                public void onFailure(@NonNull WebSocket webSocket, @NonNull Throwable t, Response response) {
                    boolean current = socket == webSocket;
                    if (current) {
                        socket = null;
                    }
                    if (settled.compareAndSet(false, true)) {
                        String detail = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                        // 只有证书校验失败才是换钥/指纹不匹配；超时和拒连要留给客户端自动重试。
                        call.reject(isCertificateFailure(t) ? "TLS_PINNING_FAILED: " + detail : "connect_failed: " + detail);
                    }
                    // 旧连接失败只负责结束自己的 connect 调用，不能通知 closed 去干扰新连接。
                    if (!current) return;
                    JSObject payload = new JSObject();
                    payload.put("code", 1006);
                    payload.put("reason", t.getMessage() == null ? "connection failed" : t.getMessage());
                    notifyListeners("closed", payload);
                }
            });
        } catch (Exception error) {
            call.reject("connect_failed: " + error.getMessage());
        }
    }

    private static boolean isCertificateFailure(Throwable error) {
        for (Throwable cursor = error; cursor != null; cursor = cursor.getCause()) {
            if (cursor instanceof java.security.cert.CertificateException) return true;
            String name = cursor.getClass().getName();
            if (name.contains("SSLPeerUnverifiedException") || name.contains("CertPathValidatorException")) return true;
        }
        return false;
    }

    @PluginMethod
    public void send(PluginCall call) {
        String frame = call.getString("frame");
        WebSocket current = socket;
        if (current == null || frame == null) {
            call.reject("socket_not_open");
            return;
        }
        if (!current.send(frame)) {
            call.reject("send_failed");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        WebSocket current = socket;
        socket = null;
        if (current != null) current.close(1000, "client disconnect");
        call.resolve();
    }

    @PluginMethod
    public void ensureDeviceKey(PluginCall call) {
        try {
            KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
            keyStore.load(null);
            if (!keyStore.containsAlias(DEVICE_KEY_ALIAS)) {
                KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
                KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(DEVICE_KEY_ALIAS, KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                        .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                        .setDigests(KeyProperties.DIGEST_SHA256)
                        .setUserAuthenticationRequired(false)
                        .build();
                generator.initialize(spec);
                generator.generateKeyPair();
            }
            java.security.cert.Certificate certificate = keyStore.getCertificate(DEVICE_KEY_ALIAS);
            JSObject result = new JSObject();
            result.put("spki", base64Url(certificate.getPublicKey().getEncoded()));
            result.put("hardwareBacked", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("device_key_failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void signChallenge(PluginCall call) {
        String payload = call.getString("payload");
        if (payload == null) {
            call.reject("Missing payload.");
            return;
        }
        try {
            KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
            keyStore.load(null);
            PrivateKey privateKey = (PrivateKey) keyStore.getKey(DEVICE_KEY_ALIAS, null);
            if (privateKey == null) {
                call.reject("device_key_missing");
                return;
            }
            Signature signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign(privateKey);
            signature.update(Base64.decode(payload, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP));
            JSObject result = new JSObject();
            result.put("signature", base64Url(signature.sign()));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("sign_failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void scanPairingQr(PluginCall call) {
        if (scanInProgress) {
            call.reject("qr_scan_in_progress");
            return;
        }
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback");
            return;
        }
        launchScanner(call);
    }

    @PermissionCallback
    private void cameraPermissionCallback(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            call.reject("qr_scan_failed: camera_permission_denied");
            return;
        }
        launchScanner(call);
    }

    private void launchScanner(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("qr_scan_failed: no_activity");
            return;
        }
        scanInProgress = true;
        try {
            startActivityForResult(call, new Intent(activity, QrScannerActivity.class), "handleScanResult");
        } catch (Exception error) {
            scanInProgress = false;
            call.reject("qr_scan_failed: " + error.getMessage());
        }
    }

    @ActivityCallback
    private void handleScanResult(PluginCall call, ActivityResult result) {
        scanInProgress = false;
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            String payload = data.getStringExtra(QrScannerActivity.EXTRA_RESULT_PAYLOAD);
            if (payload != null && !payload.isEmpty()) {
                JSObject output = new JSObject();
                output.put("payload", payload);
                call.resolve(output);
                return;
            }
            call.reject("qr_scan_failed: empty_result");
            return;
        }
        String errorCode = data == null ? null : data.getStringExtra(QrScannerActivity.EXTRA_ERROR_CODE);
        if (errorCode != null && !errorCode.isEmpty()) {
            call.reject(errorCode);
            return;
        }
        // 用户主动取消不是错误，Web 层据此静默关闭。
        call.reject("qr_scan_cancelled");
    }

    @PluginMethod
    public void getDatabasePassphrase(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("passphrase", loadOrCreateDatabasePassphrase());
            call.resolve(result);
        } catch (Exception error) {
            call.reject("db_key_failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void getDatabaseFileSizes(PluginCall call) {
        Context context = getContext();
        File db = context.getDatabasePath(DB_NAME + "SQLite.db");
        File wal = new File(db.getPath() + "-wal");
        File shm = new File(db.getPath() + "-shm");
        JSObject result = new JSObject();
        result.put("db", db.exists() ? db.length() : 0);
        result.put("wal", wal.exists() ? wal.length() : 0);
        result.put("shm", shm.exists() ? shm.length() : 0);
        call.resolve(result);
    }

    private String loadOrCreateDatabasePassphrase() throws Exception {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String stored = prefs.getString("db_passphrase", null);
        SecretKey key = getOrCreateDbKey();
        if (stored == null) {
            byte[] raw = new byte[32];
            new SecureRandom().nextBytes(raw);
            String passphrase = base64Url(raw);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            prefs.edit()
                    .putString("db_passphrase", Base64.encodeToString(cipher.doFinal(passphrase.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP))
                    .putString("db_passphrase_iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                    .apply();
            return passphrase;
        }
        String ivText = prefs.getString("db_passphrase_iv", null);
        if (ivText == null) throw new IllegalStateException("Missing stored IV.");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Base64.decode(ivText, Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(stored, Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private SecretKey getOrCreateDbKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (!keyStore.containsAlias(DB_KEY_ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(DB_KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(false)
                    .build());
            generator.generateKey();
        }
        return (SecretKey) keyStore.getKey(DB_KEY_ALIAS, null);
    }

    private X509TrustManager pinnedTrustManager(String expectedSpki) {
        return new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) {
                // 移动端只作为客户端，不接受客户端证书。
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException("Empty certificate chain.");
                try {
                    byte[] der = chain[0].getPublicKey().getEncoded();
                    String actual = base64Url(MessageDigest.getInstance("SHA-256").digest(der));
                    if (!MessageDigest.isEqual(actual.getBytes(StandardCharsets.UTF_8), expectedSpki.getBytes(StandardCharsets.UTF_8))) {
                        throw new CertificateException("SPKI pinning mismatch.");
                    }
                } catch (CertificateException error) {
                    throw error;
                } catch (Exception error) {
                    throw new CertificateException("SPKI pinning failed: " + error.getMessage());
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
    }

    private static String base64Url(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }
}
package dev.workbench.remote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 系统「打开方式」桥：把外部应用投递的 content:// 文件复制到应用缓存，再交给 WebView 预览。
 *
 * 文件只读、只进 cacheDir/open-with；JS 不能借这个插件读任意路径。
 * Capacitor 的 BridgeActivity 会把启动 intent 与热启动 intent 都转发到 handleOnNewIntent，
 * 因此这里不覆写 Activity 的 onNewIntent，冷/热启动走同一条路径。
 */
@CapacitorPlugin(name = "WorkbenchFileOpen")
public class WorkbenchFileOpenPlugin extends Plugin {
    private static final String STAGE_DIR = "open-with";
    private static final long MAX_STAGE_BYTES = 32L * 1024 * 1024;
    private static final int MAX_STAGED_DIRS = 20;
    private static final long DUPLICATE_INTENT_WINDOW_MS = 5_000;

    private static final ExecutorService COPY_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final List<JSObject> READY = Collections.synchronizedList(new ArrayList<>());
    private static final AtomicInteger BUSY = new AtomicInteger(0);
    private static volatile WorkbenchFileOpenPlugin instance;
    private static String lastIntentSignature;
    private static long lastIntentAt;

    @Override
    public void load() {
        super.load();
        instance = this;
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;

        Uri uri = intent.getData();
        if (uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
            uri = intent.getClipData().getItemAt(0).getUri();
        }
        if (uri == null) return;

        String signature = uri.toString();
        long now = System.currentTimeMillis();
        synchronized (WorkbenchFileOpenPlugin.class) {
            if (signature.equals(lastIntentSignature) && now - lastIntentAt < DUPLICATE_INTENT_WINDOW_MS) return;
            lastIntentSignature = signature;
            lastIntentAt = now;
        }
        stageUri(uri, intent.getType());
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSONArray files = new JSONArray();
        synchronized (READY) {
            for (JSObject item : READY) files.put(item);
            READY.clear();
        }
        JSObject result = new JSObject();
        result.put("files", files);
        result.put("busy", BUSY.get() > 0);
        call.resolve(result);
    }

    @PluginMethod
    public void stagePickedFile(PluginCall call) {
        String name = sanitizeName(call.getString("name", "file"));
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            call.reject("missing-data");
            return;
        }
        BUSY.incrementAndGet();
        COPY_EXECUTOR.execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (bytes.length > MAX_STAGE_BYTES) {
                    call.reject("size-limit");
                    return;
                }
                String id = UUID.randomUUID().toString();
                File destDir = stageDirectory(id);
                if (!destDir.mkdirs()) {
                    call.reject("stage-failed");
                    return;
                }
                File dest = new File(destDir, name);
                try (OutputStream out = new FileOutputStream(dest)) {
                    out.write(bytes);
                }
                pruneStaged();
                call.resolve(descriptor(id, name, mimeType, bytes.length, dest.getAbsolutePath(), System.currentTimeMillis()));
            } catch (Exception error) {
                call.reject(error.getMessage() == null ? "stage-failed" : error.getMessage());
            } finally {
                BUSY.decrementAndGet();
            }
        });
    }

    @PluginMethod
    public void deleteStagedFile(PluginCall call) {
        String path = call.getString("path");
        if (path == null || path.isEmpty()) {
            call.resolve();
            return;
        }
        try {
            File root = new File(getContext().getCacheDir(), STAGE_DIR).getCanonicalFile();
            File target = new File(path).getCanonicalFile();
            if (!target.getPath().startsWith(root.getPath() + File.separator)) {
                call.reject("outside-stage");
                return;
            }
            deleteRecursively(target);
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "delete-failed" : error.getMessage());
        }
    }

    private void stageUri(Uri uri, String intentType) {
        Context context = getContext();
        String name = sanitizeName(lastSegmentOf(uri));
        String mimeType = intentType;
        long size = -1;
        if (mimeType == null || mimeType.isEmpty()) mimeType = context.getContentResolver().getType(uri);
        if (mimeType == null || mimeType.isEmpty()) mimeType = "application/octet-stream";

        try (Cursor cursor = context.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = sanitizeName(cursor.getString(nameIndex));
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex);
            }
        } catch (Exception ignored) {
            // 提供方不给元信息时退回 URI 末段与未知大小，复制阶段再累计。
        }

        long openedAt = System.currentTimeMillis();
        if (size > MAX_STAGE_BYTES) {
            enqueue(withError(descriptor(UUID.randomUUID().toString(), name, mimeType, size, "", openedAt), "size-limit"));
            return;
        }

        String id = UUID.randomUUID().toString();
        // 元信息在上面被重新赋过值；lambda 只能捕获 effectively final 的局部变量。
        final String stagedName = name;
        final String stagedMimeType = mimeType;
        final long stagedSize = size;
        final long stagedAt = openedAt;
        BUSY.incrementAndGet();
        COPY_EXECUTOR.execute(() -> {
            try {
                File destDir = stageDirectory(id);
                if (!destDir.mkdirs()) {
                    enqueue(withError(descriptor(id, stagedName, stagedMimeType, stagedSize, "", stagedAt), "stage-failed"));
                    return;
                }
                File dest = new File(destDir, stagedName);
                long copied = 0;
                try (InputStream in = context.getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(dest)) {
                    if (in == null) throw new IOException("open-failed");
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        copied += read;
                        if (copied > MAX_STAGE_BYTES) throw new IOException("size-limit");
                        out.write(buffer, 0, read);
                    }
                } catch (Exception error) {
                    deleteRecursively(destDir);
                    enqueue(withError(descriptor(id, stagedName, stagedMimeType, stagedSize < 0 ? copied : stagedSize, "", stagedAt), error.getMessage() == null ? "copy-failed" : error.getMessage()));
                    return;
                }
                pruneStaged();
                enqueue(descriptor(id, stagedName, stagedMimeType, copied, dest.getAbsolutePath(), stagedAt));
            } finally {
                BUSY.decrementAndGet();
            }
        });
    }

    private File stageDirectory(String id) {
        return new File(new File(getContext().getCacheDir(), STAGE_DIR), id);
    }

    private void enqueue(JSObject descriptor) {
        synchronized (READY) {
            READY.add(descriptor);
        }
        emitFileOpen(descriptor);
    }

    private static void emitFileOpen(JSObject file) {
        WorkbenchFileOpenPlugin plugin = instance;
        if (plugin == null) return;
        JSObject payload = new JSObject();
        JSONArray files = new JSONArray();
        files.put(file);
        payload.put("files", files);
        Activity activity = plugin.getActivity();
        if (activity == null) {
            plugin.notifyListeners("fileOpen", payload);
            return;
        }
        activity.runOnUiThread(() -> plugin.notifyListeners("fileOpen", payload));
    }

    private void pruneStaged() {
        File root = new File(getContext().getCacheDir(), STAGE_DIR);
        File[] dirs = root.listFiles();
        if (dirs == null || dirs.length <= MAX_STAGED_DIRS) return;
        Arrays.sort(dirs, Comparator.comparingLong(File::lastModified));
        for (int index = 0; index < dirs.length - MAX_STAGED_DIRS; index += 1) {
            deleteRecursively(dirs[index]);
        }
    }

    private static JSObject descriptor(String id, String name, String mimeType, long size, String path, long openedAt) {
        JSObject item = new JSObject();
        item.put("id", id);
        item.put("name", name);
        item.put("mimeType", mimeType);
        item.put("size", size);
        item.put("path", path);
        item.put("openedAt", openedAt);
        return item;
    }

    private static JSObject withError(JSObject item, String error) {
        item.put("error", error);
        return item;
    }

    private static String lastSegmentOf(Uri uri) {
        String segment = uri.getLastPathSegment();
        return segment == null ? "file" : segment;
    }

    private static String sanitizeName(String raw) {
        String name = raw == null ? "" : raw.trim();
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        if (name.isEmpty()) name = "file";
        // 保留扩展名：过长时从前面截断。
        return name.length() > 120 ? name.substring(name.length() - 120) : name;
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) return;
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        target.delete();
    }
}

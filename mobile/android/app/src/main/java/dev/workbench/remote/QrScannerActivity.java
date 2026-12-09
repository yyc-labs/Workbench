package dev.workbench.remote;

import android.Manifest;
import android.animation.ValueAnimator;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.media.Image;
import android.os.Bundle;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.LinearInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ExperimentalGetImage;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.core.ZoomState;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.google.common.util.concurrent.ListenableFuture;
import com.google.mlkit.common.MlKitException;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.common.InputImage;

import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 内嵌扫码页：CameraX 取流 + 随 APK 打包的 ML Kit 条码模型，不依赖 Google Play 服务。
 * 倍率：双指捏合连续缩放，双击在 1× 与 2× 之间切换。
 */
public class QrScannerActivity extends AppCompatActivity {
    public static final String EXTRA_RESULT_PAYLOAD = "payload";
    public static final String EXTRA_ERROR_CODE = "errorCode";

    private static final int CAMERA_PERMISSION_REQUEST = 4102;
    private static final int MAX_CONSECUTIVE_FAILURES = 5;
    private static final float DOUBLE_TAP_ZOOM = 2f;
    private static final float MAX_ZOOM_RATIO = 8f;
    /** 捏合增益：>1 时同样的手指行程换来更大的倍率变化。 */
    private static final float ZOOM_GAIN = 1.6f;
    private static final long ZOOM_PILL_HOLD_MS = 1400L;

    private PreviewView previewView;
    private ScannerOverlay overlayView;
    private TextView zoomPill;
    private TextView zoomTip;
    private ValueAnimator scanAnimator;
    private ValueAnimator zoomAnimator;
    private ExecutorService analysisExecutor;
    private ProcessCameraProvider cameraProvider;
    private volatile Camera camera;
    private volatile BarcodeScanner scanner;
    private ScaleGestureDetector scaleDetector;
    private GestureDetector gestureDetector;
    private float pinchStartRatio = 1f;
    private float pinchScale = 1f;
    private volatile boolean zoomSupported = true;
    private final AtomicBoolean finished = new AtomicBoolean(false);
    private int consecutiveFailures = 0;

    private final Runnable hideZoomPill = () -> {
        if (zoomPill != null) zoomPill.animate().alpha(0f).setDuration(240L).start();
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        buildLayout();
        analysisExecutor = Executors.newSingleThreadExecutor();
        scanner = BarcodeScanning.getClient(
                new BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build());
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.CAMERA }, CAMERA_PERMISSION_REQUEST);
        }
    }

    private void buildLayout() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        previewView = new PreviewView(this);
        previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
        root.addView(previewView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        overlayView = new ScannerOverlay(this);
        root.addView(overlayView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        attachZoomGestures(overlayView);

        TextView title = new TextView(this);
        title.setText(R.string.scanner_title);
        title.setTextColor(0xF2FFFFFF);
        title.setTextSize(16f);
        title.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams titleParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        titleParams.topMargin = dp(27);
        root.addView(title, titleParams);

        zoomPill = new TextView(this);
        zoomPill.setTextColor(0xFFFFFFFF);
        zoomPill.setTextSize(13f);
        zoomPill.setGravity(Gravity.CENTER);
        zoomPill.setPadding(dp(13), dp(5), dp(13), dp(5));
        zoomPill.setBackground(pill(0x73000000));
        zoomPill.setAlpha(0f);
        FrameLayout.LayoutParams zoomParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        zoomParams.bottomMargin = dp(126);
        root.addView(zoomPill, zoomParams);

        TextView hint = new TextView(this);
        hint.setText(R.string.scanner_hint);
        hint.setTextColor(0xCCFFFFFF);
        hint.setTextSize(13f);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(dp(16), dp(8), dp(16), dp(8));
        hint.setBackground(pill(0x66000000));
        FrameLayout.LayoutParams hintParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        hintParams.bottomMargin = dp(76);
        root.addView(hint, hintParams);

        zoomTip = new TextView(this);
        zoomTip.setText(R.string.scanner_zoom_tip);
        zoomTip.setTextColor(0x8CFFFFFF);
        zoomTip.setTextSize(11.5f);
        zoomTip.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams tipParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        tipParams.bottomMargin = dp(44);
        root.addView(zoomTip, tipParams);

        ImageButton close = new ImageButton(this);
        close.setImageResource(R.drawable.ic_scanner_close);
        close.setBackground(ContextCompat.getDrawable(this, R.drawable.bg_scanner_close));
        close.setContentDescription(getString(R.string.scanner_cancel));
        close.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        close.setPadding(dp(9), dp(9), dp(9), dp(9));
        close.setOnClickListener(view -> cancelScan());
        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.TOP | Gravity.END);
        closeParams.topMargin = dp(18);
        closeParams.rightMargin = dp(16);
        root.addView(close, closeParams);

        setContentView(root);

        scanAnimator = ValueAnimator.ofFloat(0f, 1f);
        scanAnimator.setDuration(3400);
        scanAnimator.setInterpolator(new LinearInterpolator());
        scanAnimator.setRepeatCount(ValueAnimator.INFINITE);
        scanAnimator.setRepeatMode(ValueAnimator.RESTART);
        scanAnimator.addUpdateListener(animation -> overlayView.setScanProgress((float) animation.getAnimatedValue()));
        scanAnimator.start();
    }

    private void attachZoomGestures(View target) {
        scaleDetector = new ScaleGestureDetector(this, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScaleBegin(ScaleGestureDetector detector) {
                pinchStartRatio = currentZoomRatio();
                pinchScale = 1f;
                return true;
            }

            @Override
            public boolean onScale(ScaleGestureDetector detector) {
                // getScaleFactor() 是相对上一次事件的增量，必须自己累乘才是相对起点的总比例。
                pinchScale *= detector.getScaleFactor();
                applyZoom(pinchStartRatio * (float) Math.pow(pinchScale, ZOOM_GAIN));
                return true;
            }
        });

        gestureDetector = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDown(MotionEvent event) {
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent event) {
                if (!zoomSupported) return false;
                // 已放大时双击回到 1×，否则放大到 2×（设备上限不足 2× 时取上限）。
                float target = currentZoomRatio() > 1.05f ? 1f : Math.min(DOUBLE_TAP_ZOOM, maxZoomRatio());
                animateZoomTo(target);
                return true;
            }
        });

        // 覆盖层全屏且在按钮之下：手势全部由它消费，取景画面不需要触摸事件。
        target.setOnTouchListener((view, event) -> {
            scaleDetector.onTouchEvent(event);
            gestureDetector.onTouchEvent(event);
            return true;
        });
    }

    private ZoomState zoomState() {
        Camera current = camera;
        return current == null ? null : current.getCameraInfo().getZoomState().getValue();
    }

    private float currentZoomRatio() {
        ZoomState state = zoomState();
        return state != null ? state.getZoomRatio() : 1f;
    }

    private float maxZoomRatio() {
        ZoomState state = zoomState();
        return state != null ? Math.min(state.getMaxZoomRatio(), MAX_ZOOM_RATIO) : 1f;
    }

    private void applyZoom(float ratio) {
        Camera current = camera;
        if (current == null || !zoomSupported) return;
        ZoomState state = current.getCameraInfo().getZoomState().getValue();
        if (state == null) return;
        float min = state.getMinZoomRatio();
        float max = Math.min(state.getMaxZoomRatio(), MAX_ZOOM_RATIO);
        float clamped = Math.max(min, Math.min(max, ratio));
        current.getCameraControl().setZoomRatio(clamped);
        showZoomPill(clamped);
    }

    private void animateZoomTo(float target) {
        if (!zoomSupported) return;
        if (zoomAnimator != null) zoomAnimator.cancel();
        zoomAnimator = ValueAnimator.ofFloat(currentZoomRatio(), target);
        zoomAnimator.setDuration(240L);
        zoomAnimator.addUpdateListener(animation -> applyZoom((float) animation.getAnimatedValue()));
        zoomAnimator.start();
    }

    private void showZoomPill(float ratio) {
        if (zoomPill == null) return;
        zoomPill.setText(String.format(Locale.US, "%.1f×", ratio));
        zoomPill.animate().alpha(1f).setDuration(120L).start();
        zoomPill.removeCallbacks(hideZoomPill);
        zoomPill.postDelayed(hideZoomPill, ZOOM_PILL_HOLD_MS);
    }

    private void startCamera() {
        ListenableFuture<ProcessCameraProvider> providerFuture = ProcessCameraProvider.getInstance(this);
        providerFuture.addListener(() -> {
            if (finished.get()) return;
            try {
                cameraProvider = providerFuture.get();
                Preview preview = new Preview.Builder().build();
                preview.setSurfaceProvider(previewView.getSurfaceProvider());

                ImageAnalysis analysis = new ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build();
                analysis.setAnalyzer(analysisExecutor, this::analyzeFrame);

                cameraProvider.unbindAll();
                camera = cameraProvider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis);
                // 降级：相机没有可用变焦行程时不显示倍率提示，手势也不改倍率。
                ZoomState state = camera.getCameraInfo().getZoomState().getValue();
                if (state == null || state.getMaxZoomRatio() <= state.getMinZoomRatio() * 1.05f) {
                    zoomSupported = false;
                    if (zoomTip != null) zoomTip.setVisibility(View.GONE);
                }
            } catch (Exception error) {
                finishWithError("qr_scan_failed: camera_start_failed");
            }
        }, ContextCompat.getMainExecutor(this));
    }

    @OptIn(markerClass = ExperimentalGetImage.class)
    private void analyzeFrame(@NonNull ImageProxy proxy) {
        BarcodeScanner currentScanner = scanner;
        if (finished.get() || currentScanner == null) {
            proxy.close();
            return;
        }
        Image mediaImage = proxy.getImage();
        if (mediaImage == null) {
            proxy.close();
            return;
        }
        InputImage image = InputImage.fromMediaImage(mediaImage, proxy.getImageInfo().getRotationDegrees());
        currentScanner.process(image)
                .addOnSuccessListener(barcodes -> {
                    consecutiveFailures = 0;
                    for (Barcode barcode : barcodes) {
                        String raw = barcode.getRawValue();
                        if (raw != null && !raw.isEmpty()) {
                            finishWithPayload(raw);
                            return;
                        }
                    }
                })
                .addOnFailureListener(error -> {
                    consecutiveFailures++;
                    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                        int code = error instanceof MlKitException ? ((MlKitException) error).getErrorCode() : 0;
                        finishWithError("qr_scan_failed: scan_error_" + code);
                    }
                })
                .addOnCompleteListener(task -> proxy.close());
    }

    private void finishWithPayload(String payload) {
        if (!finished.compareAndSet(false, true)) return;
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            setResult(RESULT_OK, new Intent().putExtra(EXTRA_RESULT_PAYLOAD, payload));
            finish();
        });
    }

    private void finishWithError(String code) {
        if (!finished.compareAndSet(false, true)) return;
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            setResult(RESULT_CANCELED, new Intent().putExtra(EXTRA_ERROR_CODE, code));
            finish();
        });
    }

    private void cancelScan() {
        if (!finished.compareAndSet(false, true)) return;
        setResult(RESULT_CANCELED);
        finish();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        cancelScan();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        if (requestCode == CAMERA_PERMISSION_REQUEST) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                startCamera();
            } else {
                finishWithError("qr_scan_failed: camera_permission_denied");
            }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        finished.set(true);
        if (zoomPill != null) zoomPill.removeCallbacks(hideZoomPill);
        if (scanAnimator != null) {
            scanAnimator.cancel();
            scanAnimator = null;
        }
        if (zoomAnimator != null) {
            zoomAnimator.cancel();
            zoomAnimator = null;
        }
        ProcessCameraProvider provider = cameraProvider;
        if (provider != null) {
            provider.unbindAll();
            cameraProvider = null;
        }
        camera = null;
        BarcodeScanner currentScanner = scanner;
        if (currentScanner != null) {
            currentScanner.close();
            scanner = null;
        }
        if (analysisExecutor != null) {
            analysisExecutor.shutdown();
            analysisExecutor = null;
        }
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable pill(int color) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(18));
        return drawable;
    }

    private static final class ScannerOverlay extends View {
        private static final int PRIMARY = 0xFF0A84FF;

        private final Paint scrimPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint framePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint bandPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF frameRect = new RectF();
        private final RectF strokeRect = new RectF();
        private final Path scrimPath = new Path();
        private final Path framePath = new Path();
        private final float frameRadius;
        private final float cornerLength;
        private final float bandHeight;
        private float scanProgress = 0f;

        ScannerOverlay(Context context) {
            super(context);
            float density = context.getResources().getDisplayMetrics().density;
            frameRadius = 28f * density;
            cornerLength = 30f * density;
            bandHeight = 110f * density;
            scrimPaint.setColor(0x8C000000);
            framePaint.setStyle(Paint.Style.STROKE);
            framePaint.setStrokeWidth(1f * density);
            framePaint.setColor(0x38FFFFFF);
            cornerPaint.setStyle(Paint.Style.STROKE);
            cornerPaint.setStrokeWidth(3f * density);
            cornerPaint.setStrokeCap(Paint.Cap.ROUND);
            cornerPaint.setColor(0xF2FFFFFF);
            bandPaint.setShader(new LinearGradient(0, 0, 0, bandHeight,
                    0x000A84FF, 0xFF0A84FF, Shader.TileMode.CLAMP));
            glowPaint.setStyle(Paint.Style.STROKE);
            glowPaint.setStrokeWidth(6f * density);
            glowPaint.setStrokeCap(Paint.Cap.ROUND);
            glowPaint.setColor(PRIMARY);
            linePaint.setStrokeWidth(2f * density);
            linePaint.setStrokeCap(Paint.Cap.ROUND);
            linePaint.setColor(PRIMARY);
        }

        void setScanProgress(float progress) {
            scanProgress = progress;
            invalidate();
        }

        @Override
        protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
            float side = Math.min(width, height) * 0.7f;
            float left = (width - side) / 2f;
            float top = (height - side) / 2f - height * 0.05f;
            frameRect.set(left, top, left + side, top + side);

            float inset = cornerPaint.getStrokeWidth() / 2f;
            strokeRect.set(frameRect.left + inset, frameRect.top + inset, frameRect.right - inset, frameRect.bottom - inset);

            scrimPath.reset();
            scrimPath.setFillType(Path.FillType.EVEN_ODD);
            scrimPath.addRect(0, 0, width, height, Path.Direction.CW);
            scrimPath.addRoundRect(frameRect, frameRadius, frameRadius, Path.Direction.CW);

            framePath.reset();
            framePath.addRoundRect(frameRect, frameRadius, frameRadius, Path.Direction.CW);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            canvas.drawPath(scrimPath, scrimPaint);

            float strokeRadius = frameRadius - cornerPaint.getStrokeWidth() / 2f;
            canvas.drawRoundRect(strokeRect, strokeRadius, strokeRadius, framePaint);

            float pad = cornerPaint.getStrokeWidth();
            drawCorner(canvas, frameRect.left - pad, frameRect.top - pad,
                    frameRect.left + cornerLength, frameRect.top + cornerLength, strokeRadius);
            drawCorner(canvas, frameRect.right - cornerLength, frameRect.top - pad,
                    frameRect.right + pad, frameRect.top + cornerLength, strokeRadius);
            drawCorner(canvas, frameRect.left - pad, frameRect.bottom - cornerLength,
                    frameRect.left + cornerLength, frameRect.bottom + pad, strokeRadius);
            drawCorner(canvas, frameRect.right - cornerLength, frameRect.bottom - cornerLength,
                    frameRect.right + pad, frameRect.bottom + pad, strokeRadius);

            // 与 Web 端扫光节奏一致：入场渐显、下行、底部停顿淡出、回到起点。
            float startY = 0.16f;
            float endY = 0.82f;
            float yFraction = startY;
            float alpha = 0f;
            if (scanProgress < 0.55f) {
                float t = scanProgress / 0.55f;
                float eased = t * t * (3f - 2f * t);
                yFraction = startY + (endY - startY) * eased;
                alpha = Math.min(1f, scanProgress / 0.12f);
            } else if (scanProgress < 0.68f) {
                yFraction = endY;
                alpha = 1f - (scanProgress - 0.55f) / 0.13f;
            }

            float lineY = frameRect.top + yFraction * frameRect.height();
            float bandTop = lineY - bandHeight / 2f;
            int bandAlpha = (int) (0x38 * alpha);
            int lineAlpha = (int) (0xE6 * alpha);
            int glowAlpha = (int) (0x33 * alpha);

            canvas.save();
            canvas.clipPath(framePath);
            bandPaint.setAlpha(bandAlpha);
            canvas.translate(0, bandTop);
            canvas.drawRect(frameRect.left, 0, frameRect.right, bandHeight, bandPaint);
            canvas.restore();

            if (alpha > 0f) {
                glowPaint.setAlpha(glowAlpha);
                linePaint.setAlpha(lineAlpha);
                canvas.drawLine(frameRect.left + frameRadius * 0.4f, lineY, frameRect.right - frameRadius * 0.4f, lineY, glowPaint);
                canvas.drawLine(frameRect.left + frameRadius * 0.4f, lineY, frameRect.right - frameRadius * 0.4f, lineY, linePaint);
            }
        }

        /** 四角角标：裁出角上的方块再画整圈圆角描边，角标自然跟着圆角走。 */
        private void drawCorner(Canvas canvas, float left, float top, float right, float bottom, float radius) {
            canvas.save();
            canvas.clipRect(left, top, right, bottom);
            canvas.drawRoundRect(strokeRect, radius, radius, cornerPaint);
            canvas.restore();
        }
    }
}

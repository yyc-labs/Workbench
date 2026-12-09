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
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.media.Image;
import android.os.Bundle;
import android.view.Gravity;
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
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ExperimentalGetImage;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 内嵌扫码页：CameraX 取流 + 随 APK 打包的 ML Kit 条码模型，不依赖 Google Play 服务。
 */
public class QrScannerActivity extends AppCompatActivity {
    public static final String EXTRA_RESULT_PAYLOAD = "payload";
    public static final String EXTRA_ERROR_CODE = "errorCode";

    private static final int CAMERA_PERMISSION_REQUEST = 4102;
    private static final int MAX_CONSECUTIVE_FAILURES = 5;

    private PreviewView previewView;
    private ScannerOverlay overlayView;
    private ValueAnimator scanAnimator;
    private ExecutorService analysisExecutor;
    private ProcessCameraProvider cameraProvider;
    private volatile BarcodeScanner scanner;
    private final AtomicBoolean finished = new AtomicBoolean(false);
    private int consecutiveFailures = 0;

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

        TextView hint = new TextView(this);
        hint.setText(R.string.scanner_hint);
        hint.setTextColor(0x99FFFFFF);
        hint.setTextSize(12f);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(dp(12), dp(7), dp(12), dp(7));
        hint.setBackground(pill(0x4D000000));
        FrameLayout.LayoutParams hintParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        hintParams.bottomMargin = dp(72);
        root.addView(hint, hintParams);

        ImageButton close = new ImageButton(this);
        close.setImageResource(R.drawable.ic_scanner_close);
        close.setBackground(ContextCompat.getDrawable(this, R.drawable.bg_scanner_close));
        close.setContentDescription(getString(R.string.scanner_cancel));
        close.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        close.setPadding(dp(9), dp(9), dp(9), dp(9));
        close.setOnClickListener(view -> cancelScan());
        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.TOP | Gravity.END);
        closeParams.topMargin = dp(20);
        closeParams.rightMargin = dp(20);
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
                cameraProvider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis);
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
        if (scanAnimator != null) {
            scanAnimator.cancel();
            scanAnimator = null;
        }
        ProcessCameraProvider provider = cameraProvider;
        if (provider != null) {
            provider.unbindAll();
            cameraProvider = null;
        }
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

        private final Paint scrimPaint = new Paint();
        private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint bandPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF frameRect = new RectF();
        private final float cornerLength;
        private final float cornerInset;
        private final float bandHeight;
        private float scanProgress = 0f;

        ScannerOverlay(Context context) {
            super(context);
            float density = context.getResources().getDisplayMetrics().density;
            cornerLength = 26f * density;
            cornerInset = 1f * density;
            bandHeight = 110f * density;
            scrimPaint.setColor(0x73000000);
            cornerPaint.setStyle(Paint.Style.STROKE);
            cornerPaint.setStrokeWidth(2f * density);
            cornerPaint.setStrokeCap(Paint.Cap.ROUND);
            cornerPaint.setColor(0xB8FFFFFF);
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
            float side = Math.min(width, height) * 0.68f;
            float left = (width - side) / 2f;
            float top = (height - side) / 2f - height * 0.04f;
            frameRect.set(left, top, left + side, top + side);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float width = getWidth();
            float height = getHeight();

            canvas.drawRect(0, 0, width, frameRect.top, scrimPaint);
            canvas.drawRect(0, frameRect.bottom, width, height, scrimPaint);
            canvas.drawRect(0, frameRect.top, frameRect.left, frameRect.bottom, scrimPaint);
            canvas.drawRect(frameRect.right, frameRect.top, width, frameRect.bottom, scrimPaint);

            float half = cornerPaint.getStrokeWidth() / 2f;
            drawCorner(canvas, frameRect.left + half, frameRect.top + half, 1f, 1f);
            drawCorner(canvas, frameRect.right - half, frameRect.top + half, -1f, 1f);
            drawCorner(canvas, frameRect.left + half, frameRect.bottom - half, 1f, -1f);
            drawCorner(canvas, frameRect.right - half, frameRect.bottom - half, -1f, -1f);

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
            canvas.clipRect(frameRect);
            bandPaint.setAlpha(bandAlpha);
            canvas.translate(0, bandTop);
            canvas.drawRect(frameRect.left, 0, frameRect.right, bandHeight, bandPaint);
            canvas.restore();

            if (alpha > 0f) {
                glowPaint.setAlpha(glowAlpha);
                linePaint.setAlpha(lineAlpha);
                canvas.drawLine(frameRect.left + cornerInset, lineY, frameRect.right - cornerInset, lineY, glowPaint);
                canvas.drawLine(frameRect.left + cornerInset, lineY, frameRect.right - cornerInset, lineY, linePaint);
            }
        }

        private void drawCorner(Canvas canvas, float x, float y, float dx, float dy) {
            canvas.drawLine(x, y, x + dx * cornerLength, y, cornerPaint);
            canvas.drawLine(x, y, x, y + dy * cornerLength, cornerPaint);
        }
    }
}

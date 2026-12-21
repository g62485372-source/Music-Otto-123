package com.example.streamplayer;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.content.pm.ActivityInfo;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.URLUtil;
import android.webkit.WebViewClient;
import android.widget.ArrayAdapter;
import android.widget.AutoCompleteTextView;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import android.webkit.WebResourceResponse;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Locale;

public class MainActivity extends Activity {
    private static final int REQUEST_PICK_VIDEO = 1001;
    private static final int REQUEST_STORAGE_PERMISSION = 1002;

    private String pendingDownloadUrl;
    private String pendingDownloadUserAgent;
    private String pendingDownloadDisposition;
    private String pendingDownloadMime;

    private AutoCompleteTextView urlInput;
    private final ArrayList<String> recentUrls = new ArrayList<>();
    private ArrayAdapter<String> recentAdapter;
    private TextView statusText;
    private TextView emptyHint;
    private PlayerView playerView;
    private WebView webView;
    private ExoPlayer player;
    private volatile HashSet<String> blocked = new HashSet<>();
    private int blockedCount = 0;
    private boolean privateMode = true;

    /** Стереть всё, что сайты запомнили: куки, кэш, историю, хранилище. */
    private void wipeBrowsingData() {
        try {
            CookieManager.getInstance().removeAllCookies(null);
            CookieManager.getInstance().flush();
            WebStorage.getInstance().deleteAllData();
            webView.clearCache(true);
            webView.clearHistory();
            webView.clearFormData();
        } catch (Exception ignored) { }
    }

    private void loadPage(String url) {
        java.util.HashMap<String, String> h = new java.util.HashMap<>();
        h.put("DNT", "1");
        h.put("Sec-GPC", "1");
        webView.loadUrl(url, h);
    }

    private static final String HIDE_ADS_JS = "(function(){var s=document.createElement('style');s.textContent="
            + "'ins.adsbygoogle,.adsbygoogle,[id^=google_ads],iframe[src*=doubleclick],iframe[src*=googlesyndication],"
            + ".ad-banner,.ads-banner,.advert,.advertisement,[class*=popup-ad],[id*=popup-ad],[class*=adblock],a[href*=\\\"/click?\\\"] img{display:none!important}';"
            + "(document.head||document.documentElement).appendChild(s);})();";

    private void loadBlocklist() {
        new Thread(() -> {
            HashSet<String> set = new HashSet<>(120000);
            try (BufferedReader r = new BufferedReader(new InputStreamReader(getAssets().open("blocklist.txt"), "UTF-8"))) {
                String line;
                while ((line = r.readLine()) != null) { line = line.trim(); if (!line.isEmpty()) set.add(line); }
            } catch (Exception ignored) { }
            blocked = set;
        }).start();
    }

    private boolean isBlockedHost(String host) {
        if (host == null) return false;
        host = host.toLowerCase(Locale.ROOT);
        HashSet<String> set = blocked;
        while (true) {
            if (set.contains(host)) return true;
            int i = host.indexOf('.');
            if (i < 0 || host.indexOf('.', i + 1) < 0) return false;
            host = host.substring(i + 1);
        }
    }
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;
    private FrameLayout fullscreenLayer;
    private ViewGroup playerOldParent;
    private int playerOldIndex;
    private boolean playerFullscreen;

    private void enterFullscreenLayer(View view) {
        fullscreenLayer = new FrameLayout(this);
        fullscreenLayer.setBackgroundColor(Color.BLACK);
        fullscreenLayer.addView(view, new FrameLayout.LayoutParams(-1, -1));
        ((ViewGroup) getWindow().getDecorView()).addView(fullscreenLayer, new FrameLayout.LayoutParams(-1, -1));
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        hideSystemBars();
    }

    private void exitFullscreenLayer(View view) {
        if (fullscreenLayer != null) {
            fullscreenLayer.removeView(view);
            ((ViewGroup) getWindow().getDecorView()).removeView(fullscreenLayer);
            fullscreenLayer = null;
        }
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        showSystemBars();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @SuppressWarnings("deprecation")
    private void showSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
    }

    /** Полный экран для собственного плеера (кнопка в углу плеера). */
    private void togglePlayerFullscreen(boolean on) {
        if (on == playerFullscreen) return;
        if (on) {
            playerOldParent = (ViewGroup) playerView.getParent();
            playerOldIndex = playerOldParent.indexOfChild(playerView);
            playerOldParent.removeView(playerView);
            fullscreenLayer = new FrameLayout(this);
            fullscreenLayer.setBackgroundColor(Color.BLACK);
            fullscreenLayer.addView(playerView, new FrameLayout.LayoutParams(-1, -1));
            ((ViewGroup) getWindow().getDecorView()).addView(fullscreenLayer, new FrameLayout.LayoutParams(-1, -1));
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            hideSystemBars();
        } else {
            fullscreenLayer.removeView(playerView);
            ((ViewGroup) getWindow().getDecorView()).removeView(fullscreenLayer);
            fullscreenLayer = null;
            playerOldParent.addView(playerView, playerOldIndex);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            showSystemBars();
        }
        playerFullscreen = on;
    }


    // ---------- Режим «Браузер на весь экран» ----------
    private boolean browserMode;
    private android.widget.LinearLayout browserLayer;
    private android.widget.EditText browserUrl;
    private ViewGroup webOldParent;
    private int webOldIndex;
    private final android.os.Handler urlTicker = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable urlTick = new Runnable() {
        @Override public void run() {
            if (!browserMode) return;
            String u = webView.getUrl();
            if (u != null && browserUrl != null && !browserUrl.hasFocus()) browserUrl.setText(u);
            urlTicker.postDelayed(this, 700);
        }
    };

    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }

    private android.widget.Button barButton(String text, View.OnClickListener l) {
        android.widget.Button b = new android.widget.Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(18);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setPadding(dp(12), 0, dp(12), 0);
        b.setBackgroundResource(R.drawable.secondary_button);
        android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(-2, dp(44));
        lp.setMargins(dp(3), 0, dp(3), 0);
        b.setLayoutParams(lp);
        b.setOnClickListener(l);
        return b;
    }

    private String textToUrl(String t) {
        t = t.trim();
        if (t.isEmpty()) return null;
        if (t.contains(" ") || (!t.contains(".") && !t.contains("://") && !t.startsWith("localhost")))
            return "https://duckduckgo.com/?q=" + Uri.encode(t);
        if (!t.contains("://")) t = "https://" + t;
        return t;
    }

    @SuppressWarnings("deprecation")
    private void enterBrowser(String url) {
        releasePlayer();
        playerView.setVisibility(View.GONE);
        emptyHint.setVisibility(View.GONE);
        if (!browserMode) {
            webOldParent = (ViewGroup) webView.getParent();
            webOldIndex = webOldParent.indexOfChild(webView);
            webOldParent.removeView(webView);
            browserLayer = new android.widget.LinearLayout(this);
            browserLayer.setOrientation(android.widget.LinearLayout.VERTICAL);
            browserLayer.setBackgroundColor(Color.rgb(11, 18, 32));
            browserLayer.setOnApplyWindowInsetsListener((v, ins) -> {
                v.setPadding(0, ins.getSystemWindowInsetTop(), 0, ins.getSystemWindowInsetBottom());
                return ins;
            });
            android.widget.LinearLayout bar = new android.widget.LinearLayout(this);
            bar.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            bar.setGravity(android.view.Gravity.CENTER_VERTICAL);
            bar.setPadding(dp(6), dp(6), dp(6), dp(6));
            bar.addView(barButton("‹", v -> { if (webView.canGoBack()) webView.goBack(); }));
            browserUrl = new android.widget.EditText(this);
            browserUrl.setSingleLine(true);
            browserUrl.setBackgroundResource(R.drawable.input_background);
            browserUrl.setHint("Адрес или что найти");
            browserUrl.setHintTextColor(Color.parseColor("#718096"));
            browserUrl.setTextColor(Color.WHITE);
            browserUrl.setTextSize(14);
            browserUrl.setPadding(dp(12), 0, dp(12), 0);
            browserUrl.setImeOptions(EditorInfo.IME_ACTION_GO);
            browserUrl.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
            browserUrl.setOnFocusChangeListener((v, f) -> { if (f) browserUrl.selectAll(); });
            browserUrl.setOnEditorActionListener((v, a, e) -> {
                String u = textToUrl(browserUrl.getText().toString());
                if (u != null) { hideKeyboard(); loadPage(u); }
                return true;
            });
            bar.addView(browserUrl, new android.widget.LinearLayout.LayoutParams(0, dp(44), 1f));
            bar.addView(barButton("⟳", v -> webView.reload()));
            bar.addView(barButton("✕", v -> exitBrowser()));
            browserLayer.addView(bar, new android.widget.LinearLayout.LayoutParams(-1, -2));
            browserLayer.addView(webView, new android.widget.LinearLayout.LayoutParams(-1, 0, 1f));
            ((ViewGroup) getWindow().getDecorView()).addView(browserLayer, new FrameLayout.LayoutParams(-1, -1));
            browserLayer.requestApplyInsets();
            browserMode = true;
            urlTicker.post(urlTick);
        }
        webView.setVisibility(View.VISIBLE);
        loadPage(url);
    }

    private void exitBrowser() {
        if (!browserMode) return;
        hideKeyboard();
        browserMode = false;
        urlTicker.removeCallbacks(urlTick);
        browserLayer.removeView(webView);
        ((ViewGroup) getWindow().getDecorView()).removeView(browserLayer);
        browserLayer = null;
        webOldParent.addView(webView, webOldIndex);
        setStatus("Браузер закрыт.");
    }

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        getWindow().setStatusBarColor(Color.rgb(11, 18, 32));
        getWindow().setNavigationBarColor(Color.rgb(11, 18, 32));

        urlInput = findViewById(R.id.url_input);
        recentAdapter = new ArrayAdapter<>(this, android.R.layout.simple_dropdown_item_1line, recentUrls);
        urlInput.setAdapter(recentAdapter);
        urlInput.setThreshold(0);
        urlInput.setOnClickListener(v -> { if (!recentUrls.isEmpty()) urlInput.showDropDown(); });
        statusText = findViewById(R.id.status_text);
        emptyHint = findViewById(R.id.empty_hint);
        playerView = findViewById(R.id.player_view);
        webView = findViewById(R.id.web_view);

        Button pasteButton = findViewById(R.id.paste_button);
        Button openButton = findViewById(R.id.open_button);
        Button downloadButton = findViewById(R.id.download_button);
        Button fileButton = findViewById(R.id.file_button);

        loadBlocklist();
        configureWebView();
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);
        wipeBrowsingData();
        Button webButton = findViewById(R.id.web_button);
        Button privateButton = findViewById(R.id.private_button);
        webButton.setOnClickListener(v -> { hideKeyboard(); enterBrowser("https://duckduckgo.com/"); });
        privateButton.setOnClickListener(v -> {
            privateMode = !privateMode;
            privateButton.setText(privateMode ? "Приватный режим: вкл" : "Приватный режим: выкл");
            if (privateMode) wipeBrowsingData();
            setStatus(privateMode ? "Приватный режим: куки, кэш и история стираются при закрытии приложения." : "Приватный режим выключен: сайты могут помнить тебя между запусками.");
        });

        pasteButton.setOnClickListener(v -> pasteFromClipboard());
        openButton.setOnClickListener(v -> openEnteredUrl());
        downloadButton.setOnClickListener(v -> downloadEnteredUrl());
        fileButton.setOnClickListener(v -> pickLocalVideo());
        urlInput.setOnEditorActionListener((view, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                openEnteredUrl();
                return true;
            }
            return false;
        });
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setSaveFormData(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                // Видео на сайте просит весь экран.
                if (customView != null) { callback.onCustomViewHidden(); return; }
                customView = view;
                customCallback = callback;
                enterFullscreenLayer(view);
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                exitFullscreenLayer(customView);
                customView = null;
                if (customCallback != null) customCallback.onCustomViewHidden();
                customCallback = null;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                setStatus("Открываю страницу…");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(HIDE_ADS_JS, null);
                setStatus("Страница открыта. Заблокировано рекламы: " + blockedCount + ". Запусти видео на сайте, если оно не стартовало автоматически.");
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (isBlockedHost(request.getUrl().getHost())) {
                    blockedCount++;
                    return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String sch = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
                if (!sch.equals("http") && !sch.equals("https")) { blockedCount++; return true; } // intent://, market:// и т.п.
                if (isBlockedHost(u.getHost())) { blockedCount++; return true; }
                // Переход на другой сайт без нажатия пользователя — это обычно рекламный редирект.
                if (request.isRedirect() || !request.hasGesture()) {
                    String cur = view.getUrl() == null ? null : Uri.parse(view.getUrl()).getHost();
                    if (cur != null && u.getHost() != null && !sameSite(cur, u.getHost())) { blockedCount++; return true; }
                }
                return false;
            }

            private boolean sameSite(String a, String b) {
                String[] x = a.split("\\."), y = b.split("\\.");
                if (x.length < 2 || y.length < 2) return a.equals(b);
                return x[x.length - 2].equals(y[y.length - 2]);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    setStatus("Не удалось открыть страницу. Проверь ссылку и подключение к интернету.");
                }
            }
        });

        // Если сайт сам отдаёт файл (например, прямую ссылку «Скачать»), сохраняем только видео.
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (mimeType != null && mimeType.toLowerCase(Locale.ROOT).startsWith("video/")) {
                requestDownload(url, userAgent, contentDisposition, mimeType);
            } else {
                Toast.makeText(this, "Сохранять можно только видеофайлы.", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void downloadEnteredUrl() {
        String raw = urlInput.getText().toString().trim();
        if (raw.isEmpty()) {
            urlInput.setError("Вставь ссылку");
            return;
        }
        String candidate = raw.matches("(?i)^https?://.*") ? raw : "https://" + raw;
        Uri uri = Uri.parse(candidate);
        if (uri.getHost() == null) {
            urlInput.setError("Нужна корректная ссылка HTTP или HTTPS");
            return;
        }
        hideKeyboard();
        String lowerPath = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
        if (lowerPath.endsWith(".m3u8") || lowerPath.endsWith(".mpd")) {
            setStatus("Это потоковый плейлист, а не файл: его можно смотреть, но нельзя скачать одним файлом.");
            return;
        }
        if (!isDirectMediaUrl(uri)) {
            setStatus("Скачать можно только прямую ссылку на видеофайл (.mp4, .webm, .mkv…). Страницы сайтов скачать нельзя — их можно смотреть.");
            return;
        }
        rememberUrl(uri.toString());
        requestDownload(uri.toString(), null, null, null);
    }

    private void requestDownload(String url, String userAgent, String disposition, String mime) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingDownloadUrl = url;
            pendingDownloadUserAgent = userAgent;
            pendingDownloadDisposition = disposition;
            pendingDownloadMime = mime;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQUEST_STORAGE_PERMISSION);
            return;
        }
        startDownload(url, userAgent, disposition, mime);
    }

    private void startDownload(String url, String userAgent, String disposition, String mime) {
        try {
            String fileName = URLUtil.guessFileName(url, disposition, mime);
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle(fileName);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_MOVIES, "Potok/" + fileName);
            if (mime != null) request.setMimeType(mime);
            if (userAgent != null) request.addRequestHeader("User-Agent", userAgent);
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                setStatus("Загрузчик недоступен на этом устройстве.");
                return;
            }
            manager.enqueue(request);
            setStatus("Загрузка началась: " + fileName + ". Файл появится в Movies/Potok. Затем нажми «Открыть файл».");
        } catch (Exception e) {
            setStatus("Не удалось начать загрузку: " + e.getMessage());
        }
    }

    private void pickLocalVideo() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        startActivityForResult(intent, REQUEST_PICK_VIDEO);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, @Nullable Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_PICK_VIDEO && resultCode == RESULT_OK && data != null && data.getData() != null) {
            playDirectStream(data.getData().toString());
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_STORAGE_PERMISSION) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED && pendingDownloadUrl != null) {
                startDownload(pendingDownloadUrl, pendingDownloadUserAgent, pendingDownloadDisposition, pendingDownloadMime);
            } else {
                setStatus("Без доступа к памяти скачать видео нельзя.");
            }
            pendingDownloadUrl = null;
        }
    }

    private void pasteFromClipboard() {
        ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null || !clipboard.hasPrimaryClip()) {
            Toast.makeText(this, "Буфер обмена пуст", Toast.LENGTH_SHORT).show();
            return;
        }
        ClipData clip = clipboard.getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0) {
            Toast.makeText(this, "Буфер обмена пуст", Toast.LENGTH_SHORT).show();
            return;
        }
        CharSequence value = clip.getItemAt(0).coerceToText(this);
        if (value != null) {
            urlInput.setText(value.toString().trim());
            urlInput.setSelection(urlInput.getText().length());
        }
    }

    private void openEnteredUrl() {
        String raw = urlInput.getText().toString().trim();
        if (raw.isEmpty()) {
            urlInput.setError("Вставь ссылку");
            return;
        }

        String candidate = raw;
        if (!candidate.matches("(?i)^https?://.*")) {
            if (candidate.contains(" ") || !candidate.contains(".")) {
                candidate = "https://duckduckgo.com/?q=" + Uri.encode(candidate);
            } else {
                candidate = "https://" + candidate;
            }
        }

        Uri uri = Uri.parse(candidate);
        String scheme = uri.getScheme();
        if (uri.getHost() == null || scheme == null ||
                !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
            urlInput.setError("Нужна корректная ссылка HTTP или HTTPS");
            return;
        }

        hideKeyboard();
        String normalizedUrl = uri.toString();
        rememberUrl(normalizedUrl);
        if (isDirectMediaUrl(uri)) {
            playDirectStream(normalizedUrl);
        } else {
            openWebPage(normalizedUrl);
        }
    }

    private void rememberUrl(String url) {
        recentUrls.remove(url);
        recentUrls.add(0, url);
        while (recentUrls.size() > 8) recentUrls.remove(recentUrls.size() - 1);
        recentAdapter.notifyDataSetChanged();
    }

    private boolean isDirectMediaUrl(Uri uri) {
        String path = uri.getPath();
        if (path == null) return false;
        String lowerPath = path.toLowerCase(Locale.ROOT);
        return lowerPath.endsWith(".mp4") || lowerPath.endsWith(".m4v") ||
                lowerPath.endsWith(".mov") || lowerPath.endsWith(".webm") ||
                lowerPath.endsWith(".mkv") || lowerPath.endsWith(".3gp") ||
                lowerPath.endsWith(".ts") || lowerPath.endsWith(".m3u8") ||
                lowerPath.endsWith(".mpd");
    }

    private void playDirectStream(String url) {
        webView.stopLoading();
        webView.setVisibility(View.GONE);
        emptyHint.setVisibility(View.GONE);
        playerView.setVisibility(View.VISIBLE);

        if (player == null) {
            player = new ExoPlayer.Builder(this).build();
            playerView.setPlayer(player);
            playerView.setFullscreenButtonClickListener(this::togglePlayerFullscreen);
            player.addListener(new Player.Listener() {
                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    if (playbackState == Player.STATE_BUFFERING) {
                        setStatus("Буферизация потока…");
                    } else if (playbackState == Player.STATE_READY) {
                        setStatus("Видео готово к просмотру");
                    } else if (playbackState == Player.STATE_ENDED) {
                        setStatus("Воспроизведение завершено");
                    }
                }

                @Override
                public void onPlayerError(@NonNull PlaybackException error) {
                    setStatus("Не удалось воспроизвести поток (" + error.getErrorCodeName() + "). Проверь ссылку или ограничения источника.");
                }
            });
        }

        setStatus("Подключаю видеопоток…");
        player.setMediaItem(MediaItem.fromUri(Uri.parse(url)));
        player.prepare();
        player.play();
    }

    private void openWebPage(String url) {
        releasePlayer();
        playerView.setVisibility(View.GONE);
        emptyHint.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        setStatus("Открываю ссылку во встроенном браузере…");
        loadPage(url);
    }

    private void releasePlayer() {
        if (player != null) {
            playerView.setPlayer(null);
            player.release();
            player = null;
        }
    }

    private void hideKeyboard() {
        View focused = getCurrentFocus();
        if (focused != null) {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(focused.getWindowToken(), 0);
            focused.clearFocus();
        }
    }

    private void setStatus(String text) {
        statusText.setText(text);
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            webView.getWebChromeClient().onHideCustomView();
        } else if (playerFullscreen) {
            togglePlayerFullscreen(false);
        } else if (browserMode) {
            if (webView.canGoBack()) webView.goBack(); else exitBrowser();
        } else if (webView.getVisibility() == View.VISIBLE && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override
    protected void onPause() {
        webView.onPause();
        if (player != null) player.pause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (privateMode) wipeBrowsingData();
        releasePlayer();
        webView.stopLoading();
        webView.destroy();
        super.onDestroy();
    }
}

package io.github.amnezik.immichwrapped;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.InsetDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Objects;

/** Affiche l'éditeur servi par le conteneur Docker et ajoute ce qu'une page web ne sait pas faire. */
public class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private WebView web;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> fileCallback;
    private AlertDialog prompt;
    private Uri saving;
    private Uri shared;
    private OutputStream out;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getPreferences(MODE_PRIVATE);
        web = new WebView(this);
        setContentView(web);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new WebViewClient() {
            // Le pont Android ne doit être exposé qu'à votre serveur.
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                Uri home = Uri.parse(server());
                if (Objects.equals(target.getScheme(), home.getScheme())
                        && Objects.equals(target.getAuthority(), home.getAuthority())) {
                    return false;
                }
                startActivity(new Intent(Intent.ACTION_VIEW, target));
                return true;
            }

            // Mauvaise adresse qui répond quand même : le bouton « Serveur » n'y existe pas.
            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript("typeof window.appBack", type -> {
                    if (!"\"function\"".equals(type)) askServer("Ce n'est pas un serveur Immich Wrapped");
                });
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    askServer("Serveur injoignable : " + error.getDescription());
                }
            }
        });
        // Sans WebChromeClient, alert et confirm seraient ignorés.
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                startActivityForResult(intent, PICK_FILE);
                return true;
            }
        });

        if (server().isEmpty()) askServer("Adresse du serveur Immich Wrapped");
        else web.loadUrl(server());
    }

    private String server() {
        return prefs.getString("server", "");
    }

    private void askServer(String title) {
        if (prompt != null && prompt.isShowing()) return;
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine();
        input.setHint("192.168.1.10:8080");
        input.setText(server());
        input.setTextColor(0xFFE5E7EB);
        input.setHintTextColor(0xFF6B7280);
        input.setBackground(rounded(0xFF0A0A0A, 12));
        input.setPadding(dp(16), dp(14), dp(16), dp(14));
        FrameLayout box = new FrameLayout(this);
        box.setPadding(dp(24), dp(12), dp(24), 0);
        box.addView(input);
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(title)
                .setView(box)
                .setCancelable(!server().isEmpty())
                .setPositiveButton("Ouvrir", (dialog, which) -> {
                    String url = input.getText().toString().trim().replaceAll("/+$", "");
                    if (url.isEmpty()) {
                        web.post(() -> askServer(title));
                        return;
                    }
                    if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://" + url;
                    prefs.edit().putString("server", url).apply();
                    web.loadUrl(url);
                });
        if (!server().isEmpty()) builder.setNegativeButton("Annuler", null);
        prompt = builder.show();
        // mêmes surfaces et coins arrondis que la page
        prompt.getWindow().setBackgroundDrawable(new InsetDrawable(rounded(0xFF212121, 24), dp(16)));
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK_FILE || fileCallback == null) return;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        fileCallback.onReceiveValue(uri == null ? null : new Uri[] {uri});
        fileCallback = null;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("window.appBack ? window.appBack() : false", handled -> {
            if (!"true".equals(handled)) finish();
        });
    }

    private final class Bridge {
        /** Crée le fichier : vidéos dans Movies (visibles dans la galerie), le reste dans Téléchargements. */
        @JavascriptInterface
        public boolean begin(String name, String type) {
            boolean video = type.startsWith("video/");
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name.replaceAll("[^A-Za-z0-9._-]", "_"));
            values.put(MediaStore.MediaColumns.MIME_TYPE, type);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                    (video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS) + "/ImmichWrapped");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            try {
                saving = getContentResolver().insert(video
                        ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                        : MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                out = getContentResolver().openOutputStream(saving);
                return out != null;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean chunk(String base64) {
            try {
                out.write(Base64.decode(base64, Base64.DEFAULT));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean end(boolean ok) {
            try {
                if (out != null) out.close();
            } catch (IOException e) {
                ok = false;
            }
            out = null;
            if (saving == null) return false;
            if (ok) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                getContentResolver().update(saving, values, null, null);
                shared = saving;
            } else {
                getContentResolver().delete(saving, null, null);
            }
            saving = null;
            return ok;
        }

        @JavascriptInterface
        public void share() {
            if (shared == null) return;
            Intent send = new Intent(Intent.ACTION_SEND)
                    .setType(getContentResolver().getType(shared))
                    .putExtra(Intent.EXTRA_STREAM, shared)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            runOnUiThread(() -> startActivity(Intent.createChooser(send, "Partager la vidéo")));
        }

        @JavascriptInterface
        public void keepScreen(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void changeServer() {
            runOnUiThread(() -> askServer("Adresse du serveur Immich Wrapped"));
        }
    }
}

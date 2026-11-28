package in.kaamsetu.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware/AndroidKeyStore-backed AES-256-GCM encrypted session vault.
 * Never persists plaintext bearer tokens or serialized user credentials to disk.
 */
@CapacitorPlugin(name = "SecureSession")
public class SecureSessionPlugin extends Plugin {
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "in.kaamsetu.app.auth_session_v1";
    private static final String VAULT_PREFS = "kaamsetu_ks_vault";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String ENVELOPE_PREFIX = "v1";
    private static final int GCM_TAG_BITS = 128;
    private static final int GCM_IV_LEN = 12;
    private static final Set<String> ALLOWED_KEYS = new HashSet<>(
        Arrays.asList("kaamsetu_token", "kaamsetu_user")
    );
    private static final Object LOCK = new Object();

    private SharedPreferences getVaultPrefs() {
        return getContext().getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey getOrCreateSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            ks.deleteEntry(KEY_ALIAS);
        }

        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private static String encrypt(String key, String plaintext) throws Exception {
        SecretKey secretKey = getOrCreateSecretKey();
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, secretKey);
        cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        return ENVELOPE_PREFIX
            + ":"
            + Base64.encodeToString(iv, Base64.NO_WRAP)
            + ":"
            + Base64.encodeToString(encrypted, Base64.NO_WRAP);
    }

    private String decrypt(String key, String envelope) {
        if (envelope == null || envelope.isEmpty()) {
            return null;
        }
        String[] parts = envelope.split(":", 3);
        if (parts.length != 3 || !ENVELOPE_PREFIX.equals(parts[0])) {
            getVaultPrefs().edit().remove(key).commit();
            return null;
        }
        try {
            byte[] iv = Base64.decode(parts[1], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[2], Base64.NO_WRAP);
            if (iv.length != GCM_IV_LEN || ct.length == 0) {
                getVaultPrefs().edit().remove(key).commit();
                return null;
            }
            SecretKey secretKey = getOrCreateSecretKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_BITS, iv));
            cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
            byte[] plain = cipher.doFinal(ct);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception e) {
            // Corrupt/tampered ciphertext or invalidated Keystore key: fail closed and purge entry
            getVaultPrefs().edit().remove(key).commit();
            return null;
        }
    }

    private boolean validateKey(PluginCall call, String key) {
        if (key == null || !ALLOWED_KEYS.contains(key)) {
            call.reject("Unsupported session key");
            return false;
        }
        return true;
    }

    @PluginMethod
    public void getItem(PluginCall call) {
        String key = call.getString("key");
        if (!validateKey(call, key)) return;
        synchronized (LOCK) {
            String envelope = getVaultPrefs().getString(key, null);
            String value = decrypt(key, envelope);
            JSObject ret = new JSObject();
            ret.put("value", value);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void setItem(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (!validateKey(call, key)) return;
        if (value == null) {
            call.reject("Value must not be null");
            return;
        }
        synchronized (LOCK) {
            try {
                String envelope = encrypt(key, value);
                boolean committed = getVaultPrefs().edit().putString(key, envelope).commit();
                if (!committed) {
                    call.reject("Failed to commit encrypted session entry");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to encrypt session entry", e);
            }
        }
    }

    @PluginMethod
    public void removeItem(PluginCall call) {
        String key = call.getString("key");
        if (!validateKey(call, key)) return;
        synchronized (LOCK) {
            getVaultPrefs().edit().remove(key).commit();
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        synchronized (LOCK) {
            getVaultPrefs().edit().clear().commit();
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        }
    }
}

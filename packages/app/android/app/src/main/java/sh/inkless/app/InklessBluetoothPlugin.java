package sh.inkless.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Capacitor plugin exposing Classic Bluetooth SPP (RFCOMM channel 1) as a raw
 * byte pipe: listDevices, open, write, close, plus "data" and "closed" events.
 * All printer protocol framing lives in packages/inkless/src/core.
 */
@CapacitorPlugin(
    name = "InklessBluetooth",
    permissions = {
        @Permission(
            alias = "bluetoothConnect",
            strings = { Manifest.permission.BLUETOOTH_CONNECT }
        )
    }
)
public class InklessBluetoothPlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final int DEFAULT_MTU = 512;

    private final SppBytePipe pipe = new SppBytePipe();
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService writeExecutor = Executors.newSingleThreadExecutor();

    private BluetoothAdapter getAdapter() {
        BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return manager != null ? manager.getAdapter() : BluetoothAdapter.getDefaultAdapter();
    }

    private boolean hasBluetoothConnectPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        return getPermissionState("bluetoothConnect") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void listDevices(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "listDevicesPermissionCallback");
            return;
        }
        performListDevices(call);
    }

    @PermissionCallback
    private void listDevicesPermissionCallback(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            call.reject("Bluetooth permission is needed to find paired printers");
            return;
        }
        performListDevices(call);
    }

    @SuppressLint("MissingPermission")
    private void performListDevices(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("This device does not support Bluetooth");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth is turned off. Turn it on in Android settings and try again.");
            return;
        }
        Set<BluetoothDevice> bonded = adapter.getBondedDevices();
        List<BluetoothDevice> sorted = new ArrayList<>(bonded != null ? bonded : Set.of());
        sorted.sort(Comparator.comparing(d -> d.getName() != null ? d.getName().toLowerCase() : ""));

        JSArray devices = new JSArray();
        for (BluetoothDevice device : sorted) {
            JSObject item = new JSObject();
            item.put("address", device.getAddress());
            item.put("name", device.getName() != null ? device.getName() : "");
            devices.put(item);
        }
        JSObject result = new JSObject();
        result.put("devices", devices);
        call.resolve(result);
    }

    @PluginMethod
    public void open(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "openPermissionCallback");
            return;
        }
        performOpen(call);
    }

    @PermissionCallback
    private void openPermissionCallback(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            call.reject("Bluetooth permission is needed to connect to the printer");
            return;
        }
        performOpen(call);
    }

    @SuppressLint("MissingPermission")
    private void performOpen(PluginCall call) {
        String address = call.getString("address");
        if (address == null || address.trim().isEmpty()) {
            call.reject("Bluetooth device address is required");
            return;
        }
        int channel = call.getInt("channel", 1);
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("This device does not support Bluetooth");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth is turned off. Turn it on in Android settings and try again.");
            return;
        }

        ioExecutor.execute(() -> {
            pipe.close();
            try {
                BluetoothDevice device = adapter.getRemoteDevice(address.trim());
                BluetoothSocket socket = connectSppSocket(device, channel);
                SppBytePipe.ByteChannel byteChannel = new BluetoothSocketChannel(socket);
                pipe.attach(byteChannel, new SppBytePipe.Listener() {
                    @Override
                    public void onData(byte[] bytes) {
                        JSObject event = new JSObject();
                        event.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                        notifyListeners("data", event);
                    }

                    @Override
                    public void onClosed(String reason) {
                        JSObject event = new JSObject();
                        event.put("reason", reason);
                        notifyListeners("closed", event);
                    }
                });

                int mtu = DEFAULT_MTU;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    int maxTx = socket.getMaxTransmitPacketSize();
                    if (maxTx > 0) {
                        mtu = Math.min(DEFAULT_MTU, maxTx);
                    }
                }

                JSObject result = new JSObject();
                result.put("address", device.getAddress());
                result.put("name", device.getName() != null ? device.getName() : "");
                result.put("mtu", mtu);
                call.resolve(result);
            } catch (IllegalArgumentException error) {
                call.reject("Invalid Bluetooth address: " + address);
            } catch (IOException error) {
                pipe.close();
                call.reject("Could not open Bluetooth connection: " + error.getMessage());
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        String encoded = call.getString("data");
        if (encoded == null) {
            call.reject("data is required");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("Invalid base64 payload");
            return;
        }
        writeExecutor.execute(() -> {
            try {
                pipe.write(bytes);
                call.resolve();
            } catch (IOException error) {
                call.reject("Failed to write to printer: " + error.getMessage());
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        ioExecutor.execute(() -> {
            pipe.close();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        pipe.close();
        ioExecutor.shutdownNow();
        writeExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    /**
     * Open a Classic Bluetooth SPP RFCOMM socket. Tries standard SPP UUID first,
     * then insecure SPP UUID, then direct RFCOMM channel (for printers whose SDP
     * record is unreliable on some Android stacks).
     */
    @SuppressLint("MissingPermission")
    private BluetoothSocket connectSppSocket(BluetoothDevice device, int channel) throws IOException {
        IOException lastError = null;

        BluetoothSocket secure = null;
        try {
            secure = device.createRfcommSocketToServiceRecord(SPP_UUID);
            secure.connect();
            return secure;
        } catch (IOException error) {
            lastError = error;
            closeQuietly(secure);
        }

        BluetoothSocket insecure = null;
        try {
            insecure = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
            insecure.connect();
            return insecure;
        } catch (IOException error) {
            lastError = error;
            closeQuietly(insecure);
        }

        BluetoothSocket direct = null;
        try {
            Method createRfcomm = device.getClass().getMethod("createRfcommSocket", int.class);
            direct = (BluetoothSocket) createRfcomm.invoke(device, channel);
            if (direct != null) {
                direct.connect();
                return direct;
            }
        } catch (Exception error) {
            closeQuietly(direct);
            if (error instanceof IOException) {
                lastError = (IOException) error;
            }
        }

        throw lastError != null ? lastError : new IOException("Could not open RFCOMM channel " + channel);
    }

    private static void closeQuietly(BluetoothSocket socket) {
        if (socket == null) return;
        try {
            socket.close();
        } catch (IOException ignored) {
            // Best-effort close.
        }
    }

    private static final class BluetoothSocketChannel implements SppBytePipe.ByteChannel {
        private final BluetoothSocket socket;

        BluetoothSocketChannel(BluetoothSocket socket) {
            this.socket = socket;
        }

        @Override
        public InputStream inputStream() throws IOException {
            return socket.getInputStream();
        }

        @Override
        public OutputStream outputStream() throws IOException {
            return socket.getOutputStream();
        }

        @Override
        public void close() throws IOException {
            socket.close();
        }
    }
}

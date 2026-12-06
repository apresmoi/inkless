package sh.inkless.app;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Raw byte pipe over any bidirectional stream (Android BluetoothSocket in
 * production, piped streams in JVM unit tests). Contains no printer protocol
 * logic: bytes in, bytes out.
 */
public final class SppBytePipe {
    public interface ByteChannel extends Closeable {
        InputStream inputStream() throws IOException;
        OutputStream outputStream() throws IOException;
    }

    public interface Listener {
        void onData(byte[] bytes);
        void onClosed(String reason);
    }

    private static final int READ_BUFFER_BYTES = 1024;

    private final Object stateLock = new Object();
    private final Object writeLock = new Object();
    private ByteChannel activeChannel;
    private AtomicBoolean closingFlag;
    private Thread readerThread;

    public void attach(ByteChannel channel, Listener listener) throws IOException {
        if (channel == null) throw new IllegalArgumentException("channel is required");
        if (listener == null) throw new IllegalArgumentException("listener is required");

        InputStream input = channel.inputStream();
        // Ensure outputStream is reachable before exposing the channel as open.
        channel.outputStream();

        close();

        AtomicBoolean closing = new AtomicBoolean(false);
        Thread reader = new Thread(() -> readLoop(channel, input, listener, closing), "inkless-spp-reader");
        reader.setDaemon(true);

        synchronized (stateLock) {
            activeChannel = channel;
            closingFlag = closing;
            readerThread = reader;
        }
        reader.start();
    }

    public boolean isOpen() {
        synchronized (stateLock) {
            return activeChannel != null;
        }
    }

    public void write(byte[] bytes) throws IOException {
        if (bytes == null || bytes.length == 0) return;
        ByteChannel channel;
        synchronized (stateLock) {
            channel = activeChannel;
        }
        if (channel == null) {
            throw new IOException("Bluetooth connection is not open");
        }
        synchronized (writeLock) {
            OutputStream output = channel.outputStream();
            output.write(bytes);
            output.flush();
        }
    }

    public void close() {
        ByteChannel channel;
        AtomicBoolean closing;
        Thread reader;
        synchronized (stateLock) {
            channel = activeChannel;
            closing = closingFlag;
            reader = readerThread;
            activeChannel = null;
            closingFlag = null;
            readerThread = null;
        }
        if (closing != null) {
            closing.set(true);
        }
        if (channel != null) {
            try {
                channel.close();
            } catch (IOException ignored) {
                // Best-effort close.
            }
        }
        if (reader != null && reader != Thread.currentThread()) {
            reader.interrupt();
        }
    }

    private void readLoop(ByteChannel channel, InputStream input, Listener listener, AtomicBoolean closing) {
        byte[] buffer = new byte[READ_BUFFER_BYTES];
        String closeReason = null;
        try {
            while (!closing.get()) {
                int count = input.read(buffer);
                if (count < 0) {
                    closeReason = "The printer closed the connection";
                    break;
                }
                if (count > 0) {
                    listener.onData(Arrays.copyOf(buffer, count));
                }
            }
        } catch (IOException error) {
            if (!closing.get()) {
                closeReason = error.getMessage() != null ? error.getMessage() : "Bluetooth connection lost";
            }
        } finally {
            boolean wasActive;
            synchronized (stateLock) {
                wasActive = activeChannel == channel;
                if (wasActive) {
                    activeChannel = null;
                    closingFlag = null;
                    readerThread = null;
                }
            }
            try {
                channel.close();
            } catch (IOException ignored) {
                // Best-effort close.
            }
            if (!closing.get() && wasActive) {
                listener.onClosed(closeReason != null ? closeReason : "The printer disconnected");
            }
        }
    }
}

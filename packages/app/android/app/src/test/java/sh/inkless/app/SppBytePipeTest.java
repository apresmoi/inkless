package sh.inkless.app;

import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class SppBytePipeTest {

    private static final class PipedChannel implements SppBytePipe.ByteChannel {
        final PipedInputStream appIn;
        final PipedOutputStream remoteOut;
        final PipedInputStream remoteIn;
        final PipedOutputStream appOut;

        PipedChannel() throws IOException {
            appIn = new PipedInputStream(4096);
            remoteOut = new PipedOutputStream(appIn);
            remoteIn = new PipedInputStream(4096);
            appOut = new PipedOutputStream(remoteIn);
        }

        @Override
        public InputStream inputStream() {
            return appIn;
        }

        @Override
        public OutputStream outputStream() {
            return appOut;
        }

        @Override
        public void close() throws IOException {
            appIn.close();
            appOut.close();
            remoteIn.close();
            remoteOut.close();
        }
    }

    @Test
    public void writeAndReadPreserveBinaryBytesAcrossChunks() throws Exception {
        PipedChannel channel = new PipedChannel();
        SppBytePipe pipe = new SppBytePipe();
        ByteArrayOutputStream received = new ByteArrayOutputStream();
        CountDownLatch gotAll = new CountDownLatch(1);
        AtomicReference<String> unexpectedClose = new AtomicReference<>();

        byte[] reply = new byte[256];
        for (int i = 0; i < reply.length; i++) reply[i] = (byte) i;

        pipe.attach(channel, new SppBytePipe.Listener() {
            @Override
            public void onData(byte[] bytes) {
                synchronized (received) {
                    received.write(bytes, 0, bytes.length);
                    if (received.size() >= reply.length) {
                        gotAll.countDown();
                    }
                }
            }

            @Override
            public void onClosed(String reason) {
                unexpectedClose.set(reason);
            }
        });

        assertTrue(pipe.isOpen());

        // Write from app -> remote
        byte[] command = new byte[] { 0x64, 0x12, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, (byte) 0x9b };
        pipe.write(command);
        byte[] readAtRemote = new byte[command.length];
        int totalRead = 0;
        while (totalRead < readAtRemote.length) {
            int n = channel.remoteIn.read(readAtRemote, totalRead, readAtRemote.length - totalRead);
            assertTrue(n > 0);
            totalRead += n;
        }
        assertArrayEquals(command, readAtRemote);

        // Reply from remote -> app in two chunks
        channel.remoteOut.write(reply, 0, 100);
        channel.remoteOut.flush();
        channel.remoteOut.write(reply, 100, reply.length - 100);
        channel.remoteOut.flush();

        assertTrue("timed out waiting for reply bytes", gotAll.await(2, TimeUnit.SECONDS));
        assertArrayEquals(reply, received.toByteArray());

        pipe.close();
        assertFalse(pipe.isOpen());
        assertNull("explicit close should not emit unexpected disconnect", unexpectedClose.get());

        try {
            pipe.write(new byte[] { 0x01 });
            fail("expected IOException after close");
        } catch (IOException expected) {
            // expected
        }
    }

    @Test
    public void remoteCloseNotifiesListener() throws Exception {
        PipedChannel channel = new PipedChannel();
        SppBytePipe pipe = new SppBytePipe();
        CountDownLatch closed = new CountDownLatch(1);
        AtomicReference<String> reasonRef = new AtomicReference<>();

        pipe.attach(channel, new SppBytePipe.Listener() {
            @Override
            public void onData(byte[] bytes) {}

            @Override
            public void onClosed(String reason) {
                reasonRef.set(reason);
                closed.countDown();
            }
        });

        channel.remoteOut.close();
        assertTrue("timed out waiting for close event", closed.await(2, TimeUnit.SECONDS));
        assertNotNull(reasonRef.get());
        assertFalse(pipe.isOpen());
    }
}

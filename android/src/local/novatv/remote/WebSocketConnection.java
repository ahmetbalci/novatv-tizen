package local.novatv.remote;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;

/** Server side of one WebSocket connection (RFC 6455), text messages only. */
class WebSocketConnection {
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
    private static final int CONTINUATION = 0x0;
    private static final int TEXT = 0x1;
    private static final int CLOSE = 0x8;
    private static final int PING = 0x9;
    private static final int PONG = 0xA;

    private final Socket socket;
    private final DataInputStream in;
    private final OutputStream out;

    WebSocketConnection(Socket socket, DataInputStream in) throws IOException {
        this.socket = socket;
        this.in = in;
        this.out = socket.getOutputStream();
    }

    void acceptHandshake(String key) throws IOException {
        String accept;
        try {
            byte[] hash = MessageDigest.getInstance("SHA-1")
                    .digest((key + GUID).getBytes(StandardCharsets.US_ASCII));
            accept = Base64.getEncoder().encodeToString(hash);
        } catch (GeneralSecurityException e) {
            throw new IOException(e);
        }
        out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
    }

    void send(String message) throws IOException {
        writeFrame(TEXT, message.getBytes(StandardCharsets.UTF_8));
    }

    /** Waits for the next message; null when the other side closed the connection. */
    String read() throws IOException {
        ByteArrayOutputStream message = new ByteArrayOutputStream();
        while (true) {
            int first = in.readUnsignedByte();
            int second = in.readUnsignedByte();
            int opcode = first & 0x0F;
            long length = second & 0x7F;
            if (length == 126) length = in.readUnsignedShort();
            else if (length == 127) length = in.readLong();
            // Browsers always mask their frames
            if ((second & 0x80) == 0 || length < 0 || message.size() + length > MAX_MESSAGE_BYTES) {
                throw new IOException("invalid frame");
            }
            byte[] mask = new byte[4];
            in.readFully(mask);
            byte[] data = new byte[(int) length];
            in.readFully(data);
            for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];

            if (opcode == CLOSE) return null;
            if (opcode == PING) {
                writeFrame(PONG, data);
            } else if (opcode == TEXT || opcode == CONTINUATION) {
                message.write(data);
                if ((first & 0x80) != 0) {
                    return new String(message.toByteArray(), StandardCharsets.UTF_8);
                }
            } else if (opcode != PONG) {
                throw new IOException("unsupported frame");
            }
        }
    }

    void close() {
        try {
            socket.close();
        } catch (IOException e) {
            // Already closed
        }
    }

    private synchronized void writeFrame(int opcode, byte[] data) throws IOException {
        ByteArrayOutputStream frame = new ByteArrayOutputStream(data.length + 10);
        frame.write(0x80 | opcode);
        if (data.length < 126) {
            frame.write(data.length);
        } else if (data.length < 65536) {
            frame.write(126);
            frame.write(data.length >> 8);
            frame.write(data.length);
        } else {
            frame.write(127);
            for (int shift = 56; shift >= 0; shift -= 8) frame.write((int) ((long) data.length >> shift));
        }
        frame.write(data);
        out.write(frame.toByteArray());
    }
}

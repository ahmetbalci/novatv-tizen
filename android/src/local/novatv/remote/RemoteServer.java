package local.novatv.remote;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Passes messages between the phone screen and the TV.
 * The TV connects to the phone because TV apps cannot accept connections themselves.
 */
public class RemoteServer {
    public interface Screen {
        /** Called from any thread */
        void show(String message);
    }

    public static final int PORT = 8975;
    private static final int HANDSHAKE_TIMEOUT_MS = 5000;
    /** The TV sends a ping every 5 s, so longer silence means it was switched off */
    private static final int TV_SILENCE_MS = 15000;
    private static final int MAX_HEADER_BYTES = 8192;

    private Screen screen;
    private WebSocketConnection tv;

    public void start() {
        startThread(this::acceptLoop);
    }

    /** The new screen is told right away whether a TV is connected. */
    public void setScreen(Screen next) {
        synchronized (this) {
            screen = next;
        }
        tellTvStatus();
    }

    public void sendToTv(String message) {
        WebSocketConnection target;
        synchronized (this) {
            target = tv;
        }
        if (target == null) return;
        try {
            target.send(message);
        } catch (IOException e) {
            target.close();
        }
    }

    private static void startThread(Runnable work) {
        Thread thread = new Thread(work, "remote-server");
        thread.setDaemon(true);
        thread.start();
    }

    private void acceptLoop() {
        while (true) {
            try (ServerSocket server = new ServerSocket()) {
                server.setReuseAddress(true);
                server.bind(new InetSocketAddress(PORT));
                while (true) {
                    Socket socket = server.accept();
                    startThread(() -> serve(socket));
                }
            } catch (IOException e) {
                // Port still taken or network switched: try again shortly
                try {
                    Thread.sleep(2000);
                } catch (InterruptedException stop) {
                    return;
                }
            }
        }
    }

    private void serve(Socket socket) {
        try (Socket s = socket) {
            s.setTcpNoDelay(true);
            s.setSoTimeout(HANDSHAKE_TIMEOUT_MS);
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream()));
            String[] lines = readHeader(in).split("\r\n");
            String[] request = lines[0].split(" ");
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT),
                            lines[i].substring(colon + 1).trim());
                }
            }
            String path = request.length > 1 ? request[1] : "";
            String key = headers.get("sec-websocket-key");
            boolean isTv = path.equals("/tv") && isLocalOrigin(headers.get("origin"));
            if (key == null || !isTv) {
                // Also the answer to the TV's plain "is the phone here?" request
                s.getOutputStream().write(
                        "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"
                                .getBytes(StandardCharsets.US_ASCII));
                return;
            }
            WebSocketConnection conn = new WebSocketConnection(s, in);
            conn.acceptHandshake(key);
            s.setSoTimeout(TV_SILENCE_MS);
            runTv(conn);
        } catch (IOException | RuntimeException e) {
            // Broken or foreign connection: closed by the try block
        }
    }

    private void runTv(WebSocketConnection conn) {
        synchronized (this) {
            if (tv != null) {
                // One TV at a time, otherwise two would keep pushing each other out
                conn.close();
                return;
            }
            tv = conn;
        }
        tellTvStatus();
        try {
            String message;
            while ((message = conn.read()) != null) {
                // Answered here because the phone screen is paused while the app is in the background
                if (message.equals("{\"t\":\"ping\"}")) conn.send("{\"t\":\"pong\"}");
                else show(message);
            }
        } catch (IOException e) {
            // Treated like a normal close
        } finally {
            conn.close();
            synchronized (this) {
                tv = null;
            }
            tellTvStatus();
        }
    }

    private void tellTvStatus() {
        boolean on;
        synchronized (this) {
            on = tv != null;
        }
        show("{\"t\":\"tv\",\"on\":" + on + "}");
    }

    private void show(String message) {
        Screen target;
        synchronized (this) {
            target = screen;
        }
        if (target != null) target.show(message);
    }

    static String readHeader(DataInputStream in) throws IOException {
        StringBuilder header = new StringBuilder();
        while (header.length() < MAX_HEADER_BYTES) {
            header.append((char) in.readUnsignedByte());
            int n = header.length();
            if (n >= 4 && header.charAt(n - 1) == '\n' && header.charAt(n - 3) == '\n') {
                return header.toString();
            }
        }
        throw new IOException("header too long");
    }

    /** Keeps web sites opened on a device in the house from posing as the TV. */
    static boolean isLocalOrigin(String origin) {
        if (origin == null || !origin.startsWith("http")) return true;
        try {
            String host = URI.create(origin).getHost();
            if (host == null) return false;
            if (host.equals("localhost")) return true;
            // Only literal addresses, so no name lookup happens here
            if (!host.matches("[0-9.]+")) return false;
            InetAddress address = InetAddress.getByName(host);
            return address.isLoopbackAddress() || address.isSiteLocalAddress();
        } catch (IOException | IllegalArgumentException e) {
            return false;
        }
    }
}

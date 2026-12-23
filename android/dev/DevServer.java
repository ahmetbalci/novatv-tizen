package local.novatv.remote;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/** Runs the phone app without a phone: open http://127.0.0.1:8976 in a browser. Not part of the APK. */
public class DevServer {
    public static void main(String[] args) throws IOException {
        Path assets = Paths.get(args[0]);
        RemoteServer remote = new RemoteServer();
        remote.start();
        try (ServerSocket server = new ServerSocket(8976, 50, InetAddress.getLoopbackAddress())) {
            System.out.println("http://127.0.0.1:8976");
            while (true) {
                Socket socket = server.accept();
                new Thread(() -> serve(socket, assets, remote)).start();
            }
        }
    }

    private static void serve(Socket socket, Path assets, RemoteServer remote) {
        try (Socket s = socket) {
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream()));
            String header = RemoteServer.readHeader(in);
            for (String line : header.split("\r\n")) {
                if (!line.toLowerCase().startsWith("sec-websocket-key:")) continue;
                WebSocketConnection page = new WebSocketConnection(s, in);
                page.acceptHandshake(line.substring(line.indexOf(':') + 1).trim());
                remote.setScreen(message -> {
                    try {
                        page.send(message);
                    } catch (IOException e) {
                        page.close();
                    }
                });
                String message;
                while ((message = page.read()) != null) remote.sendToTv(message);
                return;
            }
            String name = header.split(" ")[1].replaceAll("[?].*|/", "");
            Path file = assets.resolve(name.isEmpty() ? "index.html" : name);
            boolean found = Files.isRegularFile(file);
            byte[] body = found ? Files.readAllBytes(file) : new byte[0];
            String type = name.endsWith(".css") ? "text/css"
                    : name.endsWith(".js") ? "text/javascript"
                    : URLConnection.guessContentTypeFromName(file.toString());
            s.getOutputStream().write(("HTTP/1.1 " + (found ? "200 OK" : "404 Not Found")
                    + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length
                    + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")
                    .getBytes(StandardCharsets.US_ASCII));
            s.getOutputStream().write(body);
        } catch (IOException e) {
            // Browser closed the connection
        }
    }
}

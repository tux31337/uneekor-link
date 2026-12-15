import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;

// Run from adb shell on Android. The controller captures stdout without logging addresses.
public final class LteProbe {
    public static void main(String[] args) {
        try {
            if (args.length == 0) {
                HttpsURLConnection check = connect("https://checkip.amazonaws.com/");
                if (check.getResponseCode() != 200) throw new Exception();
                try (BufferedReader input = new BufferedReader(new InputStreamReader(check.getInputStream()))) {
                    System.out.println(input.readLine().trim());
                }
                return;
            }
            if (args.length == 2 && "compare".equals(args[1])) {
                String nonce = new BufferedReader(new InputStreamReader(System.in)).readLine();
                System.out.println(sendMarker(args[0], 80, nonce));
                return;
            }
            try (Socket socket = new Socket(Proxy.NO_PROXY)) {
                try {
                    socket.connect(new InetSocketAddress(args[0], 443), 5000);
                } catch (SocketTimeoutException blocked) {
                    System.out.println("TCP_TIMEOUT");
                    return;
                }
            }
            String origin = "https://" + args[0];
            System.out.println(connect(origin + "/healthz").getResponseCode() + " " +
                connect(origin + "/v1/devices").getResponseCode());
        } catch (Exception failure) {
            System.out.println("ERROR " + failure.getClass().getSimpleName());
            System.exit(1);
        }
    }

    static String sendMarker(String host, int port, String nonce) throws Exception {
        if (nonce == null || !nonce.matches("[0-9a-f]{64}")) throw new IllegalArgumentException();
        try (Socket socket = new Socket(Proxy.NO_PROXY)) {
            socket.connect(new InetSocketAddress(host, port), 5000);
            // No credentials or address in the payload. Only SSH reports the observation.
            String marker = "HEAD /" + nonce + " HTTP/1.0\r\n\r\n";
            socket.getOutputStream().write(marker.getBytes(StandardCharsets.US_ASCII));
            socket.shutdownOutput();
            socket.setSoTimeout(5000);
            String prefix = "HTTP/1.0 204 No Content\r\nX-Link-Receipt: ";
            byte[] reply = new byte[prefix.length() + 64 + 4];
            new java.io.DataInputStream(socket.getInputStream()).readFully(reply);
            String text = new String(reply, StandardCharsets.US_ASCII);
            if (!text.startsWith(prefix) || !text.endsWith("\r\n\r\n")) throw new Exception();
            String receipt = text.substring(prefix.length(), prefix.length() + 64);
            if (!receipt.matches("[0-9a-f]{64}")) throw new Exception();
            return receipt;
        }
    }

    private static HttpsURLConnection connect(String url) throws Exception {
        HttpsURLConnection conn = (HttpsURLConnection) new URL(url).openConnection(Proxy.NO_PROXY);
        conn.setInstanceFollowRedirects(false);
        conn.setUseCaches(false);
        conn.setConnectTimeout(6000);
        conn.setReadTimeout(6000);
        conn.setRequestProperty("Connection", "close");
        return conn;
    }
}

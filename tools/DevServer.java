package com.masjid.jadwalstb;

import java.io.File;
import java.io.FileInputStream;

/**
 * Server pratinjau di PC (tanpa Android): java -cp out com.masjid.jadwalstb.DevServer <folder-assets> <folder-data> [port]
 * Berguna untuk mencoba tampilan TV dan Back Office di browser komputer.
 */
public class DevServer {
    public static void main(String[] a) throws Exception {
        final File web = new File(a[0]);
        File data = new File(a[1]);
        int port = a.length > 2 ? Integer.parseInt(a[2]) : 8080;
        data.mkdirs();
        BoServer s = new BoServer(data, path -> new FileInputStream(new File(web.getParentFile(), path)),
                json -> System.out.println("config disimpan (" + json.length() + " byte)"), () -> "192.168.1.50");
        System.out.println("Server berjalan di port " + s.start(port));
        Thread.currentThread().join();
    }
}

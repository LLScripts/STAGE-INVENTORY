package de.stageinventory.android;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

public class SecureSettingsTest {
    @Test
    public void normalizesHttpsOrigin() {
        assertEquals("https://inventar.example.test", SecureSettings.origin(" HTTPS://Inventar.Example.Test:443/ "));
        assertEquals("https://inventar.example.test:8443", SecureSettings.origin("https://inventar.example.test:8443/"));
    }

    @Test
    public void rejectsCredentialsAndUntrustedProtocols() {
        for (String value : new String[] { "http://example.test", "file:///test", "https://user@example.test",
            "https://example.test/a", "https://example.test?a=b", "https://example.test/#a", "https://example.test:0" }) {
            assertThrows(value, IllegalArgumentException.class, () -> SecureSettings.origin(value));
        }
    }
}

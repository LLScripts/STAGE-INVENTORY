package de.stageinventory.android;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class StageSessionTest {
    @Test
    public void acceptsOnlyTheExpectedHostCookie() {
        String value = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
        assertEquals(value, StageSessionPlugin.token("__Host-stage_refresh=" + value + "; Secure", "__Host-stage_refresh"));
        assertNull(StageSessionPlugin.token("stage_refresh=" + value, "__Host-stage_refresh"));
        assertNull(StageSessionPlugin.token("__Host-stage_refresh=ungültiger-Wert", "__Host-stage_refresh"));
    }

    @Test
    public void distinguishesRememberedAndTemporarySessions() {
        assertFalse(StageSessionPlugin.remembered("__Host-stage_refresh=secret; Path=/; Secure; HttpOnly"));
        assertTrue(StageSessionPlugin.remembered("__Host-stage_refresh=secret; Expires=Mon, 7 Dec 2026 20:00:00 GMT"));
    }
}

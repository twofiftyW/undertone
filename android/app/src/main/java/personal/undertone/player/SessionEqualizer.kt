package personal.undertone.player

import android.media.audiofx.Equalizer
import org.json.JSONArray
import kotlin.math.ln
import kotlin.math.roundToInt

// The active and gapless players share a session. Vendors expose different
// numbers of graphic EQ bands, so interpolate the user's curve in log Hz.
class SessionEqualizer {
    private var effect: Equalizer? = null
    private var session = -1
    private val centers = listOf(60.0, 230.0, 910.0, 3600.0, 14000.0)
    var unavailable = false
        private set

    fun release() {
        runCatching { effect?.release() }
        effect = null
        session = -1
    }

    fun apply(id: Int, bands: JSONArray?) {
        unavailable = false
        if (id != session || bands == null) release()
        if (bands == null) return
        try {
            require(id > 0 && bands.length() == 5)
            val eq = effect ?: Equalizer(0, id).also { effect = it; session = id }
            val limits = eq.bandLevelRange
            for (i in 0 until eq.numberOfBands.toInt()) {
                val hz = (eq.getCenterFreq(i.toShort()) / 1000.0).coerceIn(centers.first(), centers.last())
                val hi = centers.indexOfFirst { it >= hz }.coerceAtLeast(1)
                val lo = hi - 1
                val mix = ln(hz / centers[lo]) / ln(centers[hi] / centers[lo])
                val db = bands.getDouble(lo) * (1 - mix) + bands.getDouble(hi) * mix
                val level = (db * 100).roundToInt().coerceIn(limits[0].toInt(), limits[1].toInt())
                eq.setBandLevel(i.toShort(), level.toShort())
            }
            eq.enabled = true
        } catch (_: Exception) {
            release()
            unavailable = true
        }
    }
}

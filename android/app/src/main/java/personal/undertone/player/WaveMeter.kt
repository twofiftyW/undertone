package personal.undertone.player

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.audiofx.Visualizer
import kotlin.math.pow

// Visualizer requires RECORD_AUDIO even for our own output. Never attach to
// the system mix (session 0). Only a level is returned to the local UI.
class WaveMeter {
    private var effect: Visualizer? = null
    private var session = -1
    private val samples = ByteArray(256)
    var envelope: org.json.JSONArray? = null
        private set

    fun release() {
        runCatching { effect?.release() }
        effect = null
        session = -1
        envelope = null
    }

    fun sample(context: Context, id: Int): Double {
        envelope = null
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
            return -1.0
        if (id <= 0) return 0.0
        if (id != session) {
            release()
            session = id
            try {
                effect = Visualizer(id).apply {
                    captureSize = samples.size
                    enabled = true
                }
            } catch (_: RuntimeException) { return -2.0 }
        }
        val meter = effect ?: return -2.0
        return try {
            if (meter.getWaveForm(samples) != Visualizer.SUCCESS) return 0.0
            val wave = org.json.JSONArray()
            for (offset in samples.indices step 4) {
                var sum = 0.0
                for (i in offset until offset + 4) {
                    val amplitude = ((samples[i].toInt() and 255) - 128) / 128.0
                    sum += amplitude * amplitude
                }
                wave.put(((sum / 4).pow(1.0 / 3) * 100).toInt())
            }
            envelope = wave
            0.0
        } catch (_: RuntimeException) { -2.0 }
    }
}

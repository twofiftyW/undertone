package personal.undertone.player

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.SystemClock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

// Keep only daily totals. No audio, session URLs, file paths or playback log.
private class StatsDatabase(context: Context) : SQLiteOpenHelper(context, "listening.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE listening(owner TEXT, day TEXT, expires TEXT, song TEXT,
            metadata TEXT, ms INTEGER, PRIMARY KEY(owner, day, song))""")
        db.execSQL("CREATE INDEX expiration ON listening(expires)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
}

internal class ListeningStats(context: Context) {
    companion object {
        private val executor = Executors.newSingleThreadExecutor()
        private var store: StatsDatabase? = null // accessed only on executor
        private fun database(context: Context): SQLiteDatabase {
            val helper = store ?: StatsDatabase(context.applicationContext).also { store = it }
            return helper.writableDatabase
        }
        private fun prune(db: SQLiteDatabase) {
            db.delete("listening", "expires <= ?", arrayOf(LocalDate.now().toString()))
        }
        fun read(context: Context, owner: String): String = executor.submit<String> {
            runCatching {
                val db = database(context)
                prune(db)
                val rows = JSONArray()
                db.rawQuery("SELECT day,metadata,ms FROM listening WHERE owner=? ORDER BY day", arrayOf(owner)).use { cursor ->
                    while (cursor.moveToNext()) rows.put(JSONObject(cursor.getString(1))
                        .put("day", cursor.getString(0)).put("ms", cursor.getLong(2)))
                }
                rows.toString()
            }.getOrDefault("[]")
        }.get()
        private val artistId = Regex("mono:artist:[0-9]{17,20}")
        private fun image(url: String) = if (url.startsWith("https://") && url.length <= 1024) url else ""
    }

    private val app = context.applicationContext
    private var owner = ""
    private var song = ""
    private var metadata = ""
    private var lastPosition = 0L
    private var lastTick = 0L
    private var day: LocalDate? = null
    private var pending = 0L

    fun select(account: String, track: JSONObject) {
        stop()
        owner = account
        song = track.optString("id")
        val primary = track.optJSONArray("artists")?.optJSONObject(0)
        metadata = JSONObject().put("id", song).put("title", track.optString("title").take(300))
            .put("artist", track.optString("artist").take(300))
            .put("genre", track.optString("genre").take(160))
            .put("primary", primary?.optString("name").orEmpty().take(300))
            .put("artistId", primary?.optString("id")?.takeIf { artistId.matches(it) }.orEmpty())
            .put("portrait", image(primary?.optString("artwork").orEmpty()))
            .put("artwork", image(track.optString("artwork"))).toString()
    }

    fun stop() { lastTick = 0; flush() }

    fun sample(playing: Boolean, position: Long, now: Long) {
        if (owner.isEmpty() || song.isEmpty()) return
        val tick = SystemClock.elapsedRealtime()
        val elapsed = tick - lastTick
        val delta = position - lastPosition
        // Buffering does not advance position; a seek cannot credit skipped time.
        if (lastTick != 0L && delta in 1..(elapsed + 500)) {
            val duration = minOf(delta, elapsed + 25)
            val zone = ZoneId.systemDefault()
            val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            val sinceMidnight = now - today.atStartOfDay(zone).toInstant().toEpochMilli()
            if (duration > sinceMidnight) add(today.minusDays(1), duration - sinceMidnight)
            add(today, minOf(duration, sinceMidnight))
        }
        lastPosition = position
        lastTick = if (playing) tick else 0
        if (!playing || pending >= 5000) flush()
    }

    private fun add(date: LocalDate, ms: Long) {
        if (day != date) flush()
        day = date
        pending += ms
    }

    private fun flush() {
        val date = day ?: return
        val ms = pending
        if (ms == 0L) return
        pending = 0
        val account = owner
        val id = song
        val info = metadata
        executor.execute {
            // A storage failure must never interrupt playback.
            runCatching {
                val db = database(app)
                val expires = date.plusDays(8L - date.dayOfWeek.value).plusMonths(1)
                db.beginTransaction()
                try {
                    prune(db)
                    db.execSQL("INSERT OR IGNORE INTO listening VALUES(?,?,?,?,?,0)",
                        arrayOf(account, date.toString(), expires.toString(), id, info))
                    db.execSQL("UPDATE listening SET ms=ms+? WHERE owner=? AND day=? AND song=?",
                        arrayOf(ms, account, date.toString(), id))
                    db.setTransactionSuccessful()
                } finally { db.endTransaction() }
            }
        }
    }
}

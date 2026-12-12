import ActivityKit
import Foundation

/// What the hike's Live Activity (lock screen card + Dynamic Island) shows.
/// Shared by the app, which starts and updates it, and the widget extension,
/// which draws it.
struct HikeActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var distanceMeters: Double
        /// Nil when the phone gives no altitude: hidden rather than shown as 0.
        var climbMeters: Int?
        /// While recording: when the clock "started", allowing for pauses, so
        /// iOS can count the time up by itself between updates.
        var clockStart: Date
        /// While paused: the frozen hiking time in seconds (nil while recording).
        var pausedSeconds: Int?
        /// The turnaround line, e.g. "Turn around in 38 min (by 2:50 p.m.)".
        var turnaround: String?
        /// "good", "fair" or "poor": how much time there is to spare.
        var tone: String
    }

    /// The hike's name, e.g. "Afternoon hike".
    var name: String
}

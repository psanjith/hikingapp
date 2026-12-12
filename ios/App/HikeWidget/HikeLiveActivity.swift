import ActivityKit
import SwiftUI
import WidgetKit

// The app's colours: charcoal, cream, trail-blaze orange.
private extension Color {
    static let charcoal = Color(red: 0x24 / 255, green: 0x20 / 255, blue: 0x1D / 255)
    static let cream = Color(red: 0xF3 / 255, green: 0xEA / 255, blue: 0xD8 / 255)
    static let blaze = Color(red: 0xFF / 255, green: 0x6B / 255, blue: 0x1F / 255)
    static let mute = Color(red: 0xF3 / 255, green: 0xEA / 255, blue: 0xD8 / 255).opacity(0.6)
    static let fair = Color(red: 0xFF / 255, green: 0xB3 / 255, blue: 0x47 / 255)
    static let poor = Color(red: 0xFF / 255, green: 0x7A / 255, blue: 0x6B / 255)
}

/// Sign-style numbers, like Barlow Semi Condensed in the app.
private func numberFont(_ size: CGFloat) -> Font {
    .system(size: size, weight: .semibold).width(.condensed)
}

/// The app's trail-marker diamond.
private struct Diamond: View {
    var color: Color
    var size: CGFloat
    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.25)
            .fill(color)
            .frame(width: size, height: size)
            .rotationEffect(.degrees(45))
            .frame(width: size * 1.42, height: size * 1.42)
    }
}

private extension HikeActivityAttributes.ContentState {
    var paused: Bool { pausedSeconds != nil }
    var kilometres: String { String(format: "%.2f", distanceMeters / 1000) }
    var toneColor: Color { tone == "poor" ? .poor : tone == "fair" ? .fair : .cream }
}

/// Hiking time: counts up by itself while recording (iOS runs the clock, no
/// updates needed), frozen while paused.
private struct HikeClock: View {
    let state: HikeActivityAttributes.ContentState
    var body: some View {
        if let seconds = state.pausedSeconds {
            Text(Self.format(seconds))
        } else {
            Text(state.clockStart, style: .timer)
        }
    }

    static func format(_ seconds: Int) -> String {
        let h = seconds / 3600, m = seconds / 60 % 60, s = seconds % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }
}

private struct Stat<Value: View>: View {
    let label: String
    @ViewBuilder let value: Value
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            value.font(numberFont(30)).monospacedDigit().foregroundStyle(Color.cream)
            Text(label).font(.caption).foregroundStyle(Color.mute)
        }
    }
}

/// The card on the lock screen.
private struct LockScreenView: View {
    let name: String
    let state: HikeActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Diamond(color: state.paused ? .mute : .blaze, size: 9)
                Text(state.paused ? "Paused" : "Recording")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(state.paused ? Color.mute : Color.blaze)
                Spacer()
                Text(name).font(.subheadline).foregroundStyle(Color.mute)
            }
            HStack(alignment: .top) {
                Stat(label: "km") { Text(state.kilometres) }
                Spacer()
                Stat(label: "Time") { HikeClock(state: state) }
                    .frame(maxWidth: 120, alignment: .leading)
                if let climb = state.climbMeters {
                    Spacer()
                    Stat(label: "m climbed") { Text("\(climb)") }
                }
            }
            if let turnaround = state.turnaround {
                Text(turnaround)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(state.toneColor)
                    .lineLimit(2)
            }
        }
        .padding(16)
    }
}

struct HikeLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: HikeActivityAttributes.self) { context in
            LockScreenView(name: context.attributes.name, state: context.state)
                .activityBackgroundTint(Color.charcoal)
                .activitySystemActionForegroundColor(Color.cream)
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Stat(label: "km") { Text(state.kilometres) }.padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Stat(label: state.paused ? "Paused" : "Time") { HikeClock(state: state) }
                        .frame(maxWidth: 110, alignment: .leading)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if let turnaround = state.turnaround {
                        Text(turnaround)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(state.toneColor)
                            .lineLimit(2)
                    }
                }
            } compactLeading: {
                HStack(spacing: 4) {
                    Diamond(color: state.paused ? .mute : .blaze, size: 8)
                    Text(state.kilometres).font(numberFont(15)).monospacedDigit()
                }
            } compactTrailing: {
                HikeClock(state: state)
                    .font(numberFont(15)).monospacedDigit()
                    .frame(maxWidth: 52)
            } minimal: {
                Diamond(color: state.paused ? .mute : .blaze, size: 9)
            }
            .keylineTint(Color.blaze)
        }
    }
}

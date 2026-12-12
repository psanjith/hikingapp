import ActivityKit
import Capacitor
import Foundation

/// Lets the web app start, update and end the hike's Live Activity: the card
/// on the lock screen and in the Dynamic Island while a hike is recording.
@objc(LiveActivityPlugin)
public class LiveActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveActivityPlugin"
    public let jsName = "LiveActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
    ]

    @objc func start(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.resolve(["started": false]) }
        let state = Self.state(from: call)
        let name = call.getString("name") ?? "Hike"
        Task {
            // Only ever one card: clear any left over from a crash.
            await Self.endAll()
            guard ActivityAuthorizationInfo().areActivitiesEnabled else {
                return call.resolve(["started": false]) // Turned off in Settings.
            }
            do {
                _ = try Activity.request(
                    attributes: HikeActivityAttributes(name: name),
                    content: .init(state: state, staleDate: nil)
                )
                call.resolve(["started": true])
            } catch {
                call.reject("Couldn't show the hike on the lock screen: \(error.localizedDescription)")
            }
        }
    }

    @objc func update(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.resolve() }
        let state = Self.state(from: call)
        Task {
            for activity in Activity<HikeActivityAttributes>.activities {
                await activity.update(.init(state: state, staleDate: nil))
            }
            call.resolve()
        }
    }

    @objc func end(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.resolve() }
        Task {
            await Self.endAll()
            call.resolve()
        }
    }

    @available(iOS 16.2, *)
    private static func endAll() async {
        for activity in Activity<HikeActivityAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    private static func state(from call: CAPPluginCall) -> HikeActivityAttributes.ContentState {
        let elapsed = call.getDouble("elapsedSeconds") ?? 0
        let paused = call.getBool("paused") ?? false
        return .init(
            distanceMeters: call.getDouble("distanceMeters") ?? 0,
            climbMeters: call.getInt("climbMeters"),
            clockStart: Date().addingTimeInterval(-elapsed),
            pausedSeconds: paused ? Int(elapsed) : nil,
            turnaround: call.getString("turnaround"),
            tone: call.getString("tone") ?? "good"
        )
    }
}

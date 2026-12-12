import SwiftUI
import WidgetKit

/// The widget extension: its only job is drawing the hike's Live Activity.
@main
struct HikeWidgetBundle: WidgetBundle {
    var body: some Widget {
        HikeLiveActivity()
    }
}

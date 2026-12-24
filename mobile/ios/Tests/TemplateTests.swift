import Testing
@testable import Waft

/// Reply templates in the desktop app's format.
struct TemplateTests {
    @Test func paragraphsAndSignsSurviveTheRoundTrip() {
        let template = Prefs.Template(id: "1", name: "收到", text: "你好，\n\n价格 < 100 & \"好\"\n谢谢")
        #expect(Prefs.Template.list(json: Prefs.Template.json([template])) == [template])
    }

    @Test func desktopTemplatesAreReadAsPlainText() {
        let json = #"[{"id":"7","name":"周报","html":"<p>本周：</p><ul><li>一</li><li>二</li></ul><p><b>下周</b>&nbsp;见<br>再会</p>"}]"#
        #expect(Prefs.Template.list(json: json) == [Prefs.Template(id: "7", name: "周报", text: "本周：\n• 一\n• 二\n下周 见\n再会")])
    }

    @Test func somethingElseIsNoTemplate() {
        #expect(Prefs.Template.list(json: "not a list") == [])
    }
}

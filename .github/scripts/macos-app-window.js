// For the macOS installation check (run with `osascript -l JavaScript`):
//   windows <pid>   prints how many ordinary windows of that process are on screen
//   reopen <pid>    sends the process the message the Dock sends when its icon is clicked
ObjC.import("CoreGraphics");
ObjC.import("Foundation");

function run(argv) {
  const pid = parseInt(argv[1], 10);
  if (argv[0] === "windows") {
    const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)));
    return String(list.filter((w) => w.kCGWindowOwnerPID === pid && w.kCGWindowLayer === 0).length);
  }
  if (argv[0] === "reopen") {
    const code = (text) => text.split("").reduce((sum, letter) => sum * 256 + letter.charCodeAt(0), 0);
    const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
    const event = $.NSAppleEventDescriptor
      .appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
        code("aevt"), code("rapp"), target, -1, 0);
    const error = Ref();
    event.sendEventWithOptionsTimeoutError(1, 5, error);
    return error[0] && !error[0].isNil() ? "failed: " + ObjC.unwrap(error[0].localizedDescription) : "sent";
  }
  throw new Error("Usage: windows <pid> | reopen <pid>");
}

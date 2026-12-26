import { PHONE_APPS, detectOs, isPhone } from "./download";

const os = detectOs();
location.replace((isPhone(os) && PHONE_APPS[os]) || "/#phone");

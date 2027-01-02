import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOST_SIGNAL_MS, createModalOrder } from "@shared/lib/modalOrder";
import type { ModalSlot } from "@shared/lib/modalOrder";

const EXIT_MS = 200;
const REMOVAL_MS = 100;
const DISMISS_MS = 16;

type Controller = { name: string; presented: Controller | null; presenting: Controller | null };
type Holder = { slot: ModalSlot; controller: Controller };

/** The rules of UIKit and of the modal host of React Native, as far as they decide who is seen. */
function createPhone() {
  const root: Controller = { name: "root", presented: null, presenting: null };
  const refused: string[] = [];
  const order = createModalOrder({ onePerLevel: true });

  const present = (controller: Controller, on: Controller) => {
    if (on.presented) {
      refused.push(controller.name);
      return;
    }
    on.presented = controller;
    controller.presenting = on;
  };
  const dismiss = (controller: Controller) => {
    const holder = controller.presented ? controller : controller.presenting;
    if (holder?.presented) holder.presented.presenting = null;
    if (holder) holder.presented = null;
  };

  const sheet = (name: string, parent?: Holder) => {
    const slot = order.createSlot(parent?.slot ?? null, REMOVAL_MS);
    const controller: Controller = { name, presented: null, presenting: null };
    let givesSignal = true;
    slot.stage.subscribe(() => {
      const stage = slot.stage.get();
      if (stage === "shown" && !controller.presenting) {
        present(controller, parent?.controller ?? root);
      }
      if (stage === "leaving") setTimeout(slot.contentLeft, EXIT_MS);
      if (stage === "dismissing" && givesSignal) {
        dismiss(controller);
        setTimeout(slot.dismissed, DISMISS_MS);
      }
    });
    return {
      slot,
      controller,
      open: () => slot.want(true),
      close: () => slot.want(false),
      losesSignal: () => {
        givesSignal = false;
      },
      unmount: () => {
        givesSignal = false;
        dismiss(controller);
        slot.unmounted();
      },
    };
  };

  const seen = () => {
    const names: string[] = [];
    for (let at = root.presented; at; at = at.presented) names.push(at.name);
    return names;
  };

  return { sheet, seen, refused };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("modals on iOS", () => {
  it("shows the only modal at once", () => {
    const phone = createPhone();
    phone.sheet("menu").open();
    expect(phone.seen()).toEqual(["menu"]);
  });

  it("presents the next modal only when the closing one is gone", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    const rename = phone.sheet("rename");
    menu.open();
    rename.open();
    menu.close();
    vi.advanceTimersByTime(EXIT_MS);
    expect(rename.slot.stage.get()).toBe("hidden");
    vi.advanceTimersByTime(DISMISS_MS);
    expect(phone.seen()).toEqual(["rename"]);
    expect(phone.refused).toEqual([]);
  });

  it("keeps the order of the requests", () => {
    const phone = createPhone();
    const [first, second, third] = ["first", "second", "third"].map((name) => phone.sheet(name));
    first.open();
    second.open();
    third.open();
    first.close();
    vi.advanceTimersByTime(EXIT_MS + DISMISS_MS);
    expect(phone.seen()).toEqual(["second"]);
    second.close();
    vi.advanceTimersByTime(EXIT_MS + DISMISS_MS);
    expect(phone.seen()).toEqual(["third"]);
    expect(phone.refused).toEqual([]);
  });

  it("drops a request that is taken back while it waits", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    const rename = phone.sheet("rename");
    menu.open();
    rename.open();
    rename.close();
    menu.close();
    vi.runAllTimers();
    expect(phone.seen()).toEqual([]);
  });

  it("opens a modal inside another one at once", () => {
    const phone = createPhone();
    const comments = phone.sheet("comments");
    const menu = phone.sheet("menu", comments);
    comments.open();
    menu.open();
    expect(phone.seen()).toEqual(["comments", "menu"]);
    menu.close();
    vi.runAllTimers();
    expect(phone.seen()).toEqual(["comments"]);
  });

  it("swaps two modals inside another one", () => {
    const phone = createPhone();
    const details = phone.sheet("details");
    const menu = phone.sheet("menu", details);
    const members = phone.sheet("members", details);
    details.open();
    menu.open();
    members.open();
    menu.close();
    vi.runAllTimers();
    expect(phone.seen()).toEqual(["details", "members"]);
    expect(phone.refused).toEqual([]);
  });

  it("closes the modals inside before the one that holds them", () => {
    const phone = createPhone();
    const details = phone.sheet("details");
    const menu = phone.sheet("menu", details);
    const usage = phone.sheet("usage");
    details.open();
    menu.open();
    details.close();
    usage.open();
    vi.runAllTimers();
    expect(phone.seen()).toEqual(["usage"]);
    expect(phone.refused).toEqual([]);
  });

  it("comes back when it is opened again while it moves out", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    menu.open();
    menu.close();
    vi.advanceTimersByTime(EXIT_MS / 2);
    menu.open();
    expect(menu.slot.stage.get()).toBe("shown");
    expect(phone.seen()).toEqual(["menu"]);
  });

  it("presents again when it is opened during the dismissal", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    menu.open();
    menu.close();
    vi.advanceTimersByTime(EXIT_MS);
    expect(menu.slot.stage.get()).toBe("dismissing");
    menu.open();
    expect(menu.slot.stage.get()).toBe("dismissing");
    vi.advanceTimersByTime(DISMISS_MS);
    expect(phone.seen()).toEqual(["menu"]);
    expect(phone.refused).toEqual([]);
  });

  it("frees the level when the signal never comes", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    const rename = phone.sheet("rename");
    menu.losesSignal();
    menu.open();
    rename.open();
    menu.close();
    vi.advanceTimersByTime(EXIT_MS + LOST_SIGNAL_MS - 1);
    expect(rename.slot.stage.get()).toBe("hidden");
    vi.advanceTimersByTime(1);
    expect(rename.slot.stage.get()).toBe("shown");
  });

  it("frees the level after a modal whose component is gone", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    const rename = phone.sheet("rename");
    menu.open();
    menu.unmount();
    rename.open();
    expect(rename.slot.stage.get()).toBe("hidden");
    vi.advanceTimersByTime(REMOVAL_MS);
    expect(phone.seen()).toEqual(["rename"]);
    expect(phone.refused).toEqual([]);
  });

  it("ends a wait whose component is gone", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    const rename = phone.sheet("rename");
    menu.open();
    rename.open();
    rename.unmount();
    menu.close();
    vi.runAllTimers();
    expect(phone.seen()).toEqual([]);
  });

  it("runs what follows a modal only when that one is gone", () => {
    const phone = createPhone();
    const menu = phone.sheet("menu");
    const seenByPicker: string[][] = [];
    menu.open();
    menu.slot.afterwards(() => seenByPicker.push(phone.seen()));
    menu.close();
    vi.advanceTimersByTime(EXIT_MS);
    expect(seenByPicker).toEqual([]);
    vi.advanceTimersByTime(DISMISS_MS);
    expect(seenByPicker).toEqual([[]]);
  });

  it("still runs it when the component unmounts or the modal comes back", () => {
    const phone = createPhone();
    const run = vi.fn();
    const menu = phone.sheet("menu");
    menu.open();
    menu.slot.afterwards(run);
    menu.close();
    menu.open();
    expect(run).toHaveBeenCalledTimes(1);
    menu.slot.afterwards(run);
    menu.unmount();
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("modals elsewhere", () => {
  it("wait for nothing", () => {
    const order = createModalOrder({ onePerLevel: false });
    const menu = order.createSlot(null, REMOVAL_MS);
    const rename = order.createSlot(null, REMOVAL_MS);
    const run = vi.fn();
    menu.want(true);
    rename.want(true);
    expect(rename.stage.get()).toBe("shown");
    menu.afterwards(run);
    expect(run).toHaveBeenCalledTimes(1);
    menu.want(false);
    expect(menu.stage.get()).toBe("leaving");
    menu.contentLeft();
    expect(menu.stage.get()).toBe("hidden");
  });

  it("tell when none of them is on its way out", () => {
    const order = createModalOrder({ onePerLevel: false });
    const page = order.createSlot(null, REMOVAL_MS);
    const menu = order.createSlot(page, REMOVAL_MS);
    const run = vi.fn();
    page.want(true);
    menu.want(true);
    order.whenSettled(run);
    expect(run).toHaveBeenCalledTimes(1);
    menu.want(false);
    expect(order.isSettled()).toBe(false);
    order.whenSettled(run);
    expect(run).toHaveBeenCalledTimes(1);
    menu.contentLeft();
    expect(run).toHaveBeenCalledTimes(2);
  });
});

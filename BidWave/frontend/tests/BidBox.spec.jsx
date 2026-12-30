import { describe, it, expect, vi } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EventEmitter } from "events";

// A fake socket: tests can fire server events at the component
class FakeSocket extends EventEmitter {
  constructor() { super(); this.connected = true; this.sent = []; }
  emit(name, ...args) { if (["join_auction", "leave_auction", "join_user_room"].includes(name)) { this.sent.push([name, ...args]); return true; } return super.emit(name, ...args); }
  fire(name, ...args) { return super.emit(name, ...args); }
  on(n, f) { return super.on(n, f); } off(n, f) { return super.off(n, f); }
}
let socket;
vi.mock("../src/context/SocketContext", () => ({ useSocket: () => ({ socket }) }));
vi.mock("../src/context/AuthContext",   () => ({ useAuth:   () => ({ user: { id: 7, name: "Asha", role: "bidder" } }) }));
vi.mock("../src/api", () => ({
  placeBid:   vi.fn(() => Promise.resolve({ data: { leading: true, currentPrice: 1020 } })),
  setAutoBid: vi.fn(() => Promise.resolve({ data: { leading: true } })),
  buyNow:     vi.fn(() => Promise.resolve({ data: {} })),
}));
import { buyNow } from "../src/api";
import BidBox from "../src/components/BidBox";

const auction = (over = {}) => ({ id: 5, seller_id: 99, status: "active", current_price: "1000", bid_increment: "10",
  total_bids: 3, end_time: new Date(Date.now() + 3600e3).toISOString(), buy_now_price: null, ...over });
const show = (a, props = {}) => { socket = new FakeSocket(); return render(<BidBox auction={a} {...props} />); };

describe("BidBox", () => {
  it("shows no Buy Now button when the auction has no Buy Now price", () => {
    show(auction());
    expect(screen.queryByText(/Buy Now/i)).toBeNull();
  });

  it("shows the Buy Now button while the price is below it", () => {
    show(auction({ buy_now_price: "2000" }));
    expect(screen.getByRole("button", { name: /Buy Now for ₹2,000/ })).toBeInTheDocument();
  });

  it("asks for confirmation, then buys", async () => {
    show(auction({ buy_now_price: "2000" }));
    vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(screen.getByRole("button", { name: /Buy Now/ }));
    expect(buyNow).not.toHaveBeenCalled();
    window.confirm.mockReturnValueOnce(true);
    await userEvent.click(screen.getByRole("button", { name: /Buy Now/ }));
    await waitFor(() => expect(buyNow).toHaveBeenCalledWith({ auctionId: 5 }));
  });

  it("quick-bid buttons never offer an amount at or above the Buy Now price", () => {
    show(auction({ buy_now_price: "1300" }));
    expect(screen.getByRole("button", { name: "₹1,010" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "₹1,110" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "₹1,510" })).toBeNull();
    expect(screen.queryByRole("button", { name: "₹2,010" })).toBeNull();
  });

  it("when the next bid would reach the Buy Now price, only Buy Now is offered", () => {
    show(auction({ buy_now_price: "1005" }));
    expect(screen.getByText(/only way to win/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Min:/)).toBeNull();
    expect(screen.getByRole("button", { name: /Buy Now/ })).toBeInTheDocument();
  });

  it("Buy Now disappears once the price has reached it", () => {
    show(auction({ current_price: "2000", buy_now_price: "2000" }));
    expect(screen.queryByRole("button", { name: /Buy Now/ })).toBeNull();
  });

  it("shows the live price when a bid arrives from the server", () => {
    show(auction());
    act(() => socket.fire("new_bid", { auctionId: 5, currentPrice: 1250, amount: 1250, totalBids: 4, bidderName: "Ravi" }));
    expect(screen.getByText("₹1,250")).toBeInTheDocument();
  });

  it("closes bidding at once when the SERVER clock says the auction is over (device clock is wrong)", () => {
    // this device thinks 1 hour is left, but the server is 2 hours ahead
    show(auction(), { offsetMs: 2 * 3600e3 });
    expect(screen.getByText("Auction Ended")).toBeInTheDocument();
  });

  it("closes bidding when the end time passes while the page is open", async () => {
    vi.useFakeTimers();
    show(auction({ end_time: new Date(Date.now() + 5000).toISOString() }));
    expect(screen.queryByText("Auction Ended")).toBeNull();
    act(() => { vi.advanceTimersByTime(5100); });
    expect(screen.getByText("Auction Ended")).toBeInTheDocument();
  });

  it("joins the auction room, and joins AGAIN after every reconnect", () => {
    show(auction());
    expect(socket.sent.filter(m => m[0] === "join_auction")).toEqual([["join_auction", 5]]);
    act(() => socket.fire("connect"));      // the connection dropped and came back: rooms were lost
    expect(socket.sent.filter(m => m[0] === "join_auction").length).toBe(2);
  });

  it("catches up from the state the server sends after a reconnect", () => {
    show(auction());
    act(() => socket.fire("auction_state", { id: 5, current_price: "1800", total_bids: 11, status: "active" }));
    expect(screen.getByText("₹1,800")).toBeInTheDocument();
    act(() => socket.fire("auction_state", { id: 5, current_price: "1800", total_bids: 11, status: "closed" }));
    expect(screen.getByText("Auction Ended")).toBeInTheDocument();
  });

  it("removes only its own listeners when it goes away (another component's listener survives)", () => {
    const { unmount } = show(auction());
    const other = vi.fn(); socket.on("new_bid", other);
    unmount();
    socket.fire("new_bid", { auctionId: 5, currentPrice: 1, amount: 1, totalBids: 1, bidderName: "x" });
    expect(other).toHaveBeenCalledTimes(1);
  });

  it("a seller sees no bidding controls on their own auction", () => {
    show(auction({ seller_id: 7 }));
    expect(screen.getByText(/cannot bid on your own/i)).toBeInTheDocument();
  });
});

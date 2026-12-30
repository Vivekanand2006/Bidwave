import { describe, it, expect, vi } from "vitest";
import { render, screen, act, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import toast from "react-hot-toast";

// One stable object, like the real AuthContext (a new object per render would re-run effects forever)
const { loginUser, authValue } = vi.hoisted(() => {
  const loginUser = vi.fn();
  return { loginUser, authValue: { user: { id: 1, name: "Asha", role: "bidder" }, loginUser, logoutUser: vi.fn(), loading: false } };
});
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => authValue }));
vi.mock("../src/context/SocketContext", () => ({ useSocket: () => ({ socket: null }) }));
vi.mock("../src/api", () => ({
  login: vi.fn(), verifyOTP: vi.fn(), signup: vi.fn(),
  getMe: vi.fn(), setup2FA: vi.fn(), verify2FA: vi.fn(), disable2FA: vi.fn(),
  getSessions: vi.fn(), revokeSession: vi.fn(), logoutAll: vi.fn(),
  getAuctions: vi.fn(), getCategories: vi.fn(), getWatchlist: vi.fn(), addWatchlist: vi.fn(), removeWatchlist: vi.fn(),
  getWonAuctions: vi.fn(), getMyBids: vi.fn(), getMyAuctions: vi.fn(),
}));
import * as api from "../src/api";
import Login from "../src/pages/Login";
import Signup from "../src/pages/Signup";
import Security from "../src/pages/Security";
import Home from "../src/pages/Home";
import Dashboard from "../src/pages/Dashboard";
import PaymentSuccess from "../src/pages/PaymentSuccess";
import Countdown from "../src/components/Countdown";

const inRouter = (ui, path = "/") => render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>);

describe("Login with two-factor", () => {
  it("asks for the authenticator code after the password, and sends the short-lived token with it", async () => {
    api.login.mockResolvedValue({ data: { requiresOTP: true, tempToken: "temp-123" } });
    api.verifyOTP.mockResolvedValue({ data: { accessToken: "a", refreshToken: "r", user: { id: 1, role: "bidder" } } });
    inRouter(<Login />);
    await userEvent.type(screen.getByPlaceholderText("you@email.com"), "a@b.co");
    await userEvent.type(screen.getByPlaceholderText("••••••••"), "Passw0rd!x");
    await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
    expect(await screen.findByText(/code from your authenticator app/i)).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText("000000"), "12a3456");        // letters are ignored, 6 digits kept
    await userEvent.click(screen.getByRole("button", { name: /Verify code/i }));
    await waitFor(() => expect(api.verifyOTP).toHaveBeenCalledWith({ tempToken: "temp-123", otp: "123456" }));
    expect(loginUser).toHaveBeenCalled();
  });

  it("a normal login without 2FA signs in directly", async () => {
    api.login.mockResolvedValue({ data: { accessToken: "a", refreshToken: "r", user: { id: 1, role: "bidder" } } });
    inRouter(<Login />);
    await userEvent.type(screen.getByPlaceholderText("you@email.com"), "a@b.co");
    await userEvent.type(screen.getByPlaceholderText("••••••••"), "Passw0rd!x");
    await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(loginUser).toHaveBeenCalled());
    expect(api.verifyOTP).not.toHaveBeenCalled();
  });
});

describe("Signup", () => {
  it("applies the same 8-character rule as the server", async () => {
    inRouter(<Signup />);
    await userEvent.type(screen.getByPlaceholderText("John Doe"), "Asha");
    await userEvent.type(screen.getByPlaceholderText("you@email.com"), "a@b.co");
    await userEvent.type(screen.getByPlaceholderText(/Min 8 characters/), "abc1234");
    await userEvent.type(screen.getByPlaceholderText("Repeat password"), "abc1234");
    await userEvent.click(screen.getByRole("button", { name: /Create Account/i }));
    expect(api.signup).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/at least 8/));
  });
});

describe("Countdown", () => {
  it("uses the server's clock: a device running 2 hours slow still shows the auction as ended", () => {
    const end = new Date(Date.now() + 3600e3).toISOString();         // by the device clock: 1 hour left
    render(<Countdown endTime={end} offsetMs={2 * 3600e3} />);       // the server is 2 hours ahead
    expect(screen.getByText(/Auction Ended/)).toBeInTheDocument();
  });
  it("and shows the remaining time normally when the clocks agree", () => {
    render(<Countdown endTime={new Date(Date.now() + 3 * 3600e3 + 5000).toISOString()} />);
    expect(screen.getByText("hrs")).toBeInTheDocument();
    expect(screen.queryByText(/Auction Ended/)).toBeNull();
  });
  it("calls onExpire once when the time runs out", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    render(<Countdown endTime={new Date(Date.now() + 2500).toISOString()} onExpire={onExpire} />);
    act(() => { vi.advanceTimersByTime(4000); });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe("Security page", () => {
  const prepare = (enabled, devices = []) => {
    api.getMe.mockResolvedValue({ data: { two_fa_enabled: enabled } });
    api.getSessions.mockResolvedValue({ data: devices });
  };
  it("lists signed-in devices and signs one out", async () => {
    prepare(false, [{ id: 3, user_agent: "Chrome on Laptop", last_used_at: new Date().toISOString() }]);
    api.revokeSession.mockResolvedValue({});
    inRouter(<Security />);
    expect(await screen.findByText("Chrome on Laptop")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(api.revokeSession).toHaveBeenCalledWith(3));
  });
  it("turning on 2FA: shows the QR code, then confirms with the 6-digit code", async () => {
    prepare(false);
    api.setup2FA.mockResolvedValue({ data: { qrCode: "data:image/png;base64,AAA", secret: "ABCDEF" } });
    api.verify2FA.mockResolvedValue({});
    inRouter(<Security />);
    await userEvent.click(await screen.findByRole("button", { name: /Turn on 2FA/ }));
    expect(await screen.findByAltText("2FA QR code")).toBeInTheDocument();
    expect(screen.getByText(/ABCDEF/)).toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: /Confirm and turn on/ });
    expect(confirm).toBeDisabled();                                           // needs all 6 digits
    await userEvent.type(screen.getByPlaceholderText("000000"), "654321");
    await userEvent.click(confirm);
    await waitFor(() => expect(api.verify2FA).toHaveBeenCalledWith({ token: "654321" }));
    expect(await screen.findByText(/two-factor login is/i)).toBeInTheDocument();
  });
  it("turning it off needs the password and a code", async () => {
    prepare(true);
    api.disable2FA.mockResolvedValue({});
    inRouter(<Security />);
    const off = await screen.findByRole("button", { name: /Turn off 2FA/ });
    expect(off).toBeDisabled();
    await userEvent.type(screen.getByPlaceholderText("Password"), "Passw0rd!x");
    await userEvent.type(screen.getByPlaceholderText("000000"), "111222");
    await userEvent.click(off);
    await waitFor(() => expect(api.disable2FA).toHaveBeenCalledWith({ password: "Passw0rd!x", token: "111222" }));
  });
});

describe("Home search", () => {
  it("waits for you to stop typing: one request, not one per key", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getAuctions.mockResolvedValue({ data: { auctions: [], pagination: {} } });
    api.getCategories.mockResolvedValue({ data: [] });
    api.getWatchlist.mockResolvedValue({ data: [] });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    inRouter(<Home />);
    await waitFor(() => expect(api.getAuctions).toHaveBeenCalledTimes(1));
    api.getAuctions.mockClear();
    await user.type(screen.getByPlaceholderText("Search auctions..."), "lamp");
    expect(api.getAuctions).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(api.getAuctions).toHaveBeenCalledTimes(1);
    expect(api.getAuctions.mock.calls[0][0].search).toBe("lamp");
  });
});

describe("Dashboard counts", () => {
  it("counts only bids you are leading on running auctions, the real watchlist size, and excludes refunds from 'pending payment'", async () => {
    api.getMyBids.mockResolvedValue({ data: [
      { id: 1, status: "active", auction_status: "active", auction_id: 1, auction_title: "A", amount: 5 },
      { id: 2, status: "active", auction_status: "closed", auction_id: 2, auction_title: "B", amount: 5 },
      { id: 3, status: "outbid", auction_status: "active", auction_id: 3, auction_title: "C", amount: 5 }] });
    api.getWonAuctions.mockResolvedValue({ data: [
      { id: 9, title: "x", payment_status: "refunded", current_price: 1 },
      { id: 10, title: "y", payment_status: "pending", current_price: 1 },
      { id: 11, title: "z", payment_status: "paid", current_price: 1 }] });
    api.getWatchlist.mockResolvedValue({ data: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] });
    inRouter(<Dashboard />);
    // each card reads like "🔨Active Bids1": the number is the last thing in it
    const value = async (label) => Number((await screen.findByText(label)).closest("a").textContent.match(/(\d+)$/)[1]);
    await waitFor(async () => expect(await value("Watchlist")).toBe(4));
    expect(await value("Active Bids")).toBe(1);        // not the closed auction, not the outbid one
    expect(await value("Pending Payment")).toBe(1);    // not the refunded one, not the paid one
  });
});

describe("Payment success page", () => {
  const page = () => render(
    <MemoryRouter initialEntries={["/payment/success?auctionId=4"]}>
      <Routes><Route path="/payment/success" element={<PaymentSuccess />} /></Routes>
    </MemoryRouter>);

  it("does not claim success until the server says the payment is paid", async () => {
    api.getWonAuctions
      .mockResolvedValueOnce({ data: [{ id: 4, payment_status: "pending" }] })
      .mockResolvedValue({ data: [{ id: 4, payment_status: "paid" }] });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    page();
    expect(screen.getByText(/Confirming your payment/)).toBeInTheDocument();
    expect(screen.queryByText("Payment Successful!")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(await screen.findByText("Payment Successful!")).toBeInTheDocument();
  });

  it("if confirmation never arrives it says so honestly, and tells the user not to pay twice", async () => {
    api.getWonAuctions.mockResolvedValue({ data: [{ id: 4, payment_status: "pending" }] });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    page();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(await screen.findByText(/confirming/i)).toBeInTheDocument();
    expect(screen.getByText(/do not need to pay again/i)).toBeInTheDocument();
    expect(screen.queryByText("Payment Successful!")).toBeNull();
  });
});

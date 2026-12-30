import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import toast from "react-hot-toast";

vi.mock("../src/api", () => ({
  createAuction: vi.fn(() => Promise.resolve({ data: {} })),
  getCategories: vi.fn(() => Promise.resolve({ data: [{ id: 1, name: "Art" }] })),
  uploadImage:   vi.fn(() => Promise.resolve({ data: { url: "/uploads/abc.png" } })),
}));
import { createAuction, uploadImage } from "../src/api";
import CreateAuction from "../src/pages/CreateAuction";

const show = () => render(<MemoryRouter><CreateAuction /></MemoryRouter>);
const field = (label) => screen.getByText(label, { exact: false }).closest("div").querySelector("input");

describe("Create Auction form", () => {
  it("keeps focus while typing: a whole title can be typed in one go", async () => {
    show();
    const title = screen.getByPlaceholderText(/Vintage Rolex/i);
    await userEvent.type(title, "Vintage Rolex Watch");
    expect(title).toHaveValue("Vintage Rolex Watch");
    expect(title).toHaveFocus();
  });

  it("keeps focus in number fields too", async () => {
    show();
    const price = screen.getByPlaceholderText("e.g. 500");
    await userEvent.type(price, "12500");
    expect(price).toHaveValue(12500);
    expect(price).toHaveFocus();
  });

  it("sends the end time as an exact moment (ISO with Z), not a bare local time", async () => {
    show();
    await userEvent.type(screen.getByPlaceholderText(/Vintage Rolex/i), "Lamp");
    await userEvent.type(screen.getByPlaceholderText("e.g. 500"), "500");
    fireEvent.change(field("Auction End Time"), { target: { value: "2099-01-01T10:30" } });
    await userEvent.click(screen.getByRole("button", { name: /Submit for Approval/i }));
    await waitFor(() => expect(createAuction).toHaveBeenCalled());
    const sent = createAuction.mock.calls[0][0];
    expect(sent.endTime).toBe(new Date("2099-01-01T10:30").toISOString());
    expect(sent.endTime.endsWith("Z")).toBe(true);
  });

  it("refuses a Buy Now price that is not higher than the start price", async () => {
    show();
    await userEvent.type(screen.getByPlaceholderText(/Vintage Rolex/i), "Lamp");
    await userEvent.type(screen.getByPlaceholderText("e.g. 500"), "500");
    const buyNow = screen.getAllByPlaceholderText("Optional")[1];
    await userEvent.type(buyNow, "400");
    fireEvent.change(field("Auction End Time"), { target: { value: "2099-01-01T10:30" } });
    await userEvent.click(screen.getByRole("button", { name: /Submit for Approval/i }));
    expect(createAuction).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Buy Now price/i));
  });

  it("uploads the picture through the shared client and saves the returned link", async () => {
    show();
    const file = new File([new Uint8Array([1, 2, 3])], "pic.png", { type: "image/png" });
    await userEvent.upload(document.querySelector('input[type="file"]'), file);
    await waitFor(() => expect(uploadImage).toHaveBeenCalledTimes(1));
    await userEvent.type(screen.getByPlaceholderText(/Vintage Rolex/i), "Lamp");
    await userEvent.type(screen.getByPlaceholderText("e.g. 500"), "500");
    fireEvent.change(field("Auction End Time"), { target: { value: "2099-01-01T10:30" } });
    await userEvent.click(screen.getByRole("button", { name: /Submit for Approval/i }));
    await waitFor(() => expect(createAuction).toHaveBeenCalled());
    expect(createAuction.mock.calls[0][0].imageUrl).toBe("/uploads/abc.png");
  });
});

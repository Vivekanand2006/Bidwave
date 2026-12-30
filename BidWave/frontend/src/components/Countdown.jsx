import { useState, useEffect } from "react";

// Defined outside Countdown so it is not re-created every second
function Box({ val, label, urgent }) {
  return (
    <div className={`flex flex-col items-center px-3 py-2 rounded-xl min-w-[52px]
      ${urgent ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-700"}`}>
      <span className="text-xl font-bold leading-none">{String(val).padStart(2, "0")}</span>
      <span className="text-xs opacity-70 mt-0.5">{label}</span>
    </div>
  );
}

// offsetMs = (server clock − this device's clock). A phone with a wrong clock would otherwise show
// the wrong time left; the server decides when bidding really closes.
export default function Countdown({ endTime, onExpire, offsetMs = 0 }) {
  const calc = () => {
    const diff = new Date(endTime) - (Date.now() + offsetMs);
    if (diff <= 0) return null;
    return {
      days:    Math.floor(diff / 86400000),
      hours:   Math.floor((diff % 86400000) / 3600000),
      minutes: Math.floor((diff % 3600000) / 60000),
      seconds: Math.floor((diff % 60000) / 1000),
    };
  };

  const [time, setTime] = useState(calc());

  useEffect(() => {
    const interval = setInterval(() => {
      const t = calc();
      setTime(t);
      if (!t) {
        clearInterval(interval);
        onExpire?.();
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [endTime, offsetMs]);

  if (!time) return (
    <div className="flex items-center gap-2 text-red-500 font-bold">
      <span className="animate-pulse">●</span> Auction Ended
    </div>
  );

  const urgent = time.days === 0 && time.hours === 0 && time.minutes < 10;

  return (
    <div>
      <p className={`text-xs font-medium mb-2 ${urgent ? "text-red-500" : "text-gray-500"}`}>
        {urgent ? "⚠️ Ending soon!" : "⏰ Time remaining"}
      </p>
      <div className="flex gap-2">
        {time.days > 0 && <Box val={time.days} label="days" urgent={urgent} />}
        <Box val={time.hours}   label="hrs" urgent={urgent} />
        <Box val={time.minutes} label="min" urgent={urgent} />
        <Box val={time.seconds} label="sec" urgent={urgent} />
      </div>
    </div>
  );
}

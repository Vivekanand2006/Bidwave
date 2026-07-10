import { useState, useEffect } from "react";

export default function Countdown({ endTime, onExpire }) {
  const calc = () => {
    const diff = new Date(endTime) - new Date();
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
  }, [endTime]);

  if (!time) return (
    <div className="flex items-center gap-2 text-red-500 font-bold">
      <span className="animate-pulse">●</span> Auction Ended
    </div>
  );

  const urgent = time.days === 0 && time.hours === 0 && time.minutes < 10;

  const Box = ({ val, label }) => (
    <div className={`flex flex-col items-center px-3 py-2 rounded-xl min-w-[52px]
      ${urgent ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-700"}`}>
      <span className="text-xl font-bold leading-none">{String(val).padStart(2, "0")}</span>
      <span className="text-xs opacity-70 mt-0.5">{label}</span>
    </div>
  );

  return (
    <div>
      <p className={`text-xs font-medium mb-2 ${urgent ? "text-red-500" : "text-gray-500"}`}>
        {urgent ? "⚠️ Ending soon!" : "⏰ Time remaining"}
      </p>
      <div className="flex gap-2">
        {time.days > 0 && <Box val={time.days}    label="days" />}
        <Box val={time.hours}   label="hrs"  />
        <Box val={time.minutes} label="min"  />
        <Box val={time.seconds} label="sec"  />
      </div>
    </div>
  );
}

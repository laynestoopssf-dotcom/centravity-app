"use client";

import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";

export interface ActivityHistoryPoint {
  name: string;
  Touches: number;
  Quotes: number;
  Bound: number;
}

/** 7-Day Activity History (Team Scoreboard). Lazy-loaded so recharts stays out of /dashboard's initial JS. */
export default function ActivityHistoryChart({ data, isService }: { data: ActivityHistoryPoint[]; isService: boolean }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
        <defs>
          <linearGradient id="colorTouches" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3}/><stop offset="95%" stopColor="#3b82f6" stopOpacity={0}/></linearGradient>
          <linearGradient id="colorQuotes" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3}/><stop offset="95%" stopColor="#8b5cf6" stopOpacity={0}/></linearGradient>
          <linearGradient id="colorBound" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/><stop offset="95%" stopColor="#10b981" stopOpacity={0}/></linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#9ca3af'}} dy={10} />
        <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#9ca3af'}} />
        <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
        <Area type="monotone" name="Touches" dataKey="Touches" stroke="#3b82f6" strokeWidth={3} fillOpacity={1} fill="url(#colorTouches)" />
        <Area type="monotone" name={isService ? "Complex Res" : "Quotes"} dataKey="Quotes" stroke="#8b5cf6" strokeWidth={3} fillOpacity={1} fill="url(#colorQuotes)" />
        <Area type="monotone" name={isService ? "Cross-Sells" : "Apps"} dataKey="Bound" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorBound)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

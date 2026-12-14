import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./qos.css";

export const metadata: Metadata = {
    title: "QoS Under Fire | Daniel Alves",
    description: "Interactive lab for QoS, congestion and web availability.",
};
export const viewport: Viewport = { themeColor: "#101720", colorScheme: "dark" };

export default function Layout({ children }: { children: ReactNode }) {
    return <html lang="en"><body>{children}</body></html>;
}

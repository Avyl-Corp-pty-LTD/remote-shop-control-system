export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      shop_memberships: {
        Row: {
          created_at: string
          id: string
          revoked_at: string | null
          role: Database["public"]["Enums"]["shop_role"]
          shop_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          revoked_at?: string | null
          role: Database["public"]["Enums"]["shop_role"]
          shop_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["shop_role"]
          shop_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_memberships_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_session_state_history: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          changed_at: string
          changed_by: string
          from_state: Database["public"]["Enums"]["shop_session_state"] | null
          id: string
          seq: number
          session_id: string
          shop_id: string
          to_state: Database["public"]["Enums"]["shop_session_state"]
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          changed_at?: string
          changed_by: string
          from_state?: Database["public"]["Enums"]["shop_session_state"] | null
          id?: string
          seq: number
          session_id: string
          shop_id: string
          to_state: Database["public"]["Enums"]["shop_session_state"]
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          changed_at?: string
          changed_by?: string
          from_state?: Database["public"]["Enums"]["shop_session_state"] | null
          id?: string
          seq?: number
          session_id?: string
          shop_id?: string
          to_state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_history_session_shop_fkey"
            columns: ["session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "shop_session_state_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_sessions: {
        Row: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        Insert: {
          business_date: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        Update: {
          business_date?: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          opened_at?: string
          opened_by?: string
          shop_id?: string
          state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
          {
            foreignKeyName: "shop_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shops: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      activate_shop_session: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      begin_shop_closing: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      close_shop_session: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      open_shop_session: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      resume_shop_trading: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
    }
    Enums: {
      shop_role: "owner" | "worker"
      shop_session_state: "open" | "active" | "closing" | "closed"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      shop_role: ["owner", "worker"],
      shop_session_state: ["open", "active", "closing", "closed"],
    },
  },
} as const
